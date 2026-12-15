import { DatabaseSync } from 'node:sqlite';
import { randomBytes, createHash, generateKeyPairSync, createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const [, , command, arg, limit='1'] = process.argv;
const dir = resolve(process.env.PRINTKIT_LICENSE_DIR || 'storage/printkit-dev');
mkdirSync(dir,{recursive:true,mode:0o700});
const file=join(dir,'signing.pem');
if(command==='init'){
  const {privateKey}=generateKeyPairSync('ed25519');
  writeFileSync(file,privateKey.export({type:'pkcs8',format:'pem'}),{flag:'wx',mode:0o600});
}
const secret=createPrivateKey(readFileSync(file));
const db=new DatabaseSync(join(dir,'licenses.sqlite'));
db.exec(`PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000;
CREATE TABLE IF NOT EXISTS licenses(id INTEGER PRIMARY KEY, digest TEXT UNIQUE, expiry INTEGER, seats INTEGER, revoked INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS devices(license INTEGER REFERENCES licenses(id), device TEXT, PRIMARY KEY(license,device));`);
const digest=k=>createHash('sha256').update(k).digest('hex');
const now=()=>Math.floor(Date.now()/1000);
function issue(key,device,nonce){
  if(!/^PKT-[a-f0-9]{40}$/.test(key)||![device,nonce].every(x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x))) return null;
  db.exec('BEGIN IMMEDIATE');
  try{
    const row=db.prepare('SELECT * FROM licenses WHERE digest=?').get(digest(key));
    const issued=now();
    if(!row||row.revoked||row.expiry<=issued) return null;
    const ids=db.prepare('SELECT device FROM devices WHERE license=?').all(row.id);
    if(!ids.some(x=>x.device===device)){
      if(ids.length>=row.seats)return null;
      db.prepare('INSERT INTO devices VALUES (?,?)').run(row.id,device);
    }
    const body=JSON.stringify({product:'PrintKit',id:row.id,device,nonce,issued,until:Math.min(row.expiry,issued+604800)});
    return {body,sig:sign(null,Buffer.from(body),secret).toString('hex')};
  }finally{db.exec('COMMIT')}
}
switch(command){
 case 'init': case 'public':
  console.log(Buffer.from(createPublicKey(secret).export({format:'jwk'}).x,'base64url').toString('hex')); break;
 case 'create': {
  if(!/^[1-9]\d{0,4}$/.test(arg)||!/^[1-9]\d{0,2}$/.test(limit))throw Error('create DAYS SEATS');
  const key='PKT-'+randomBytes(20).toString('hex');
  db.prepare('INSERT INTO licenses(digest,expiry,seats) VALUES(?,?,?)').run(digest(key),now()+Number(arg)*86400,Number(limit));
  console.log(key);break;
 }
 case 'list':console.table(db.prepare('SELECT id,expiry,seats,revoked,count(device) AS used FROM licenses LEFT JOIN devices ON license=id GROUP BY id').all());break;
 case 'revoke':db.prepare('UPDATE licenses SET revoked=1 WHERE id=?').run(arg);break;
 case 'serve':
  createServer(async(req,res)=>{
    const end=(status,data='')=>res.writeHead(status,{'Cache-Control':'no-store','Content-Type':'application/json'}).end(data);
    if(req.method!=='POST'||req.url!=='/activate')return end(404);
    let raw='';
    try{
      for await(const part of req){raw+=part;if(raw.length>2048)return end(413)}
      const {key,device,nonce}=JSON.parse(raw);
      if(typeof key!=='string')return end(400);
      const token=issue(key,device,nonce);
      return token?end(200,JSON.stringify(token)):end(403);
    }catch{return end(400)}
  }).listen(Number(process.env.PORT||47831),'127.0.0.1',function(){console.log('ready');if(process.send)process.on('message',()=>process.send(this.address().port))});break;
 default: throw Error('init | public | create DAYS SEATS | list | revoke ID | serve');
}
