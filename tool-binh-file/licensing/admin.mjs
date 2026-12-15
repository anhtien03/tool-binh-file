import {DatabaseSync} from 'node:sqlite';
import {randomBytes,createHash} from 'node:crypto';
import {createServer} from 'node:http';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {spawn} from 'node:child_process';

const db=new DatabaseSync(resolve(process.env.PRINTKIT_LICENSE_DIR || 'storage/printkit-dev','licenses.sqlite'));
db.exec('PRAGMA busy_timeout=3000; PRAGMA foreign_keys=ON;');
db.prepare('SELECT id,expiry,seats,revoked FROM licenses LIMIT 1').get();
db.exec(`CREATE TABLE IF NOT EXISTS contacts(
 license INTEGER PRIMARY KEY REFERENCES licenses(id),name TEXT,phone TEXT,email TEXT,note TEXT,suffix TEXT);
 CREATE TABLE IF NOT EXISTS license_events(
 id INTEGER PRIMARY KEY, license INTEGER, action TEXT, at INTEGER);`);
const now=()=>Math.floor(Date.now()/1000);
const digest=k=>createHash('sha256').update(k).digest('hex');
function validate(ok){if(!ok)throw Error('invalid')}
function field(s,max){validate(typeof s==='string'&&s.length<=max);return s.trim()}
function count(n,max){validate(Number.isInteger(n)&&n>0&&n<=max);return n}

function execute(data){
 const {action}=data;
 if(action==='list')return {
   rows:db.prepare(`SELECT l.id,l.expiry,l.seats,l.revoked,c.name,c.phone,c.email,c.note,c.suffix,
     (SELECT count(*) FROM devices WHERE license=l.id) used
     FROM licenses l LEFT JOIN contacts c ON l.id=c.license ORDER BY l.id DESC`).all(),
   events:db.prepare('SELECT license,action,at FROM license_events ORDER BY id DESC LIMIT 100').all()
 };
 let id=data.id,key;
 db.exec('BEGIN IMMEDIATE');
 try{
   if(action==='create'){
     key='PKT-'+randomBytes(20).toString('hex');
     id=db.prepare('INSERT INTO licenses(digest,expiry,seats) VALUES(?,?,?)')
       .run(digest(key),now()+count(data.days,36500)*86400,count(data.seats,999)).lastInsertRowid;
   }else validate(db.prepare('SELECT id FROM licenses WHERE id=?').get(count(id,Number.MAX_SAFE_INTEGER)));
   switch(action){
     case 'create':case 'edit':{
       const name=field(data.name,120),email=field(data.email,160);
       validate(name && (!email || /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)));
       db.prepare(`INSERT INTO contacts VALUES (?,?,?,?,?,?)
       ON CONFLICT(license) DO UPDATE SET name=excluded.name,phone=excluded.phone,email=excluded.email,note=excluded.note`)
       .run(id,name,field(data.phone,40),email,field(data.note,800),key?.slice(-6)??null);break;
     }
     case 'renew':db.prepare('UPDATE licenses SET expiry=max(expiry,?)+? WHERE id=?').run(now(),count(data.days,36500)*86400,id);break;
     case 'lock':case 'unlock':db.prepare('UPDATE licenses SET revoked=? WHERE id=?').run(Number(action==='lock'),id);break;
     case 'reset':
       db.prepare('DELETE FROM devices WHERE license=?').run(id);
       if(data.rotate===true){
         key='PKT-'+randomBytes(20).toString('hex');
         db.prepare('UPDATE licenses SET digest=? WHERE id=?').run(digest(key),id);
         db.prepare('INSERT INTO contacts(license,suffix) VALUES(?,?) ON CONFLICT(license) DO UPDATE SET suffix=excluded.suffix').run(id,key.slice(-6));
       }
       break;
     default:throw Error('invalid');
   }
   db.prepare('INSERT INTO license_events(license,action,at) VALUES(?,?,?)').run(id,key&&action==='reset'?'rotate':action,now());
   db.exec('COMMIT');return {id,key};
 }catch(e){db.exec('ROLLBACK');throw e}
}

const token=randomBytes(32).toString('hex');
const pages=new Map([['/','admin.html'],['/admin.css','admin.css'],['/admin.js','admin.js']]);
let origin;
const server=createServer(async(req,res)=>{
 res.setHeader('Cache-Control','no-store');
 res.setHeader('Referrer-Policy','no-referrer');
 res.setHeader('Content-Security-Policy',"default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
 res.setHeader('X-Content-Type-Options','nosniff');
 const end=(status,obj)=>res.writeHead(status,{'Content-Type':'application/json'}).end(JSON.stringify(obj));
 if('http://'+req.headers.host!==origin)return end(403,{});
 if(req.method==='GET'&&pages.has(req.url)){
   const mime=req.url==='/'?'text/html':req.url.endsWith('js')?'text/javascript':'text/css';
   return res.writeHead(200,{'Content-Type':mime+'; charset=utf-8'}).end(readFileSync(new URL(pages.get(req.url),import.meta.url)));
 }
 if(req.method!=='POST'||req.url!=='/api')return end(404,{});
 if(req.headers.origin!==origin||req.headers.authorization!=='Bearer '+token)return end(403,{});
 try{
   let raw='';req.setEncoding('utf8');
   for await(const part of req){raw+=part;if(raw.length>10000)return end(413,{})}
   end(200,execute(JSON.parse(raw)));
 }catch(e){end(e.message==='invalid'?400:500,{})}
});
server.listen(0,'127.0.0.1',()=>{
 origin='http://127.0.0.1:'+server.address().port;
 const link=origin+'/#'+token;
 if(process.send)process.send(link);
 else{
   console.log('PrintKit Admin | Ctrl+C to close. Private session URL:\n'+link);
   if(process.platform==='win32')spawn('rundll32.exe',['url.dll,FileProtocolHandler',link],{windowsHide:true});
 }
});