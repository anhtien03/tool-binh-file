import {randomBytes, createHash, sign, timingSafeEqual} from 'node:crypto';
const digest=s=>createHash('sha256').update(s).digest('hex');
const requireValid=x=>{if(!x)throw Error('invalid')};
const int=(x,max)=>{requireValid(Number.isInteger(x)&&x>0&&x<=max);return x};
const text=(x,n)=>{requireValid(typeof x==='string'&&x.length<=n);return x.trim()};
const keygen=()=>'PKT-'+randomBytes(20).toString('hex');
export const schema=[
 'CREATE SCHEMA IF NOT EXISTS printkit',
 'CREATE TABLE IF NOT EXISTS printkit.keys(id serial PRIMARY KEY,digest text UNIQUE NOT NULL,suffix text,expiry bigint,seats integer,revoked integer DEFAULT 0,name text,phone text,email text,note text)',
 'CREATE TABLE IF NOT EXISTS printkit.devices(license integer REFERENCES printkit.keys,device text,PRIMARY KEY(license,device))',
 'CREATE TABLE IF NOT EXISTS printkit.events(id serial PRIMARY KEY,license integer,action text,at bigint)'
];
export async function run(db,action,d,auth,config){
 const now=Math.floor(Date.now()/1000);
 const rows=async(sql,...args)=>(await db.query(sql,args)).rows;
 const denied={status:403,data:{}};
 if(action==='activate'){
  const {key,device,nonce}=d;
  requireValid(typeof key==='string'&&/^PKT-[a-f0-9]{40}$/.test(key)&&[device,nonce].every(x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x)));
  const [r]=await rows('SELECT * FROM printkit.keys WHERE digest=$1 FOR UPDATE',digest(key));
  if(!r||r.revoked||r.expiry<=now)return denied;
  const devices=await rows('SELECT device FROM printkit.devices WHERE license=$1',r.id);
  if(!devices.some(x=>x.device===device)){
   if(devices.length>=r.seats)return denied;
   await rows('INSERT INTO printkit.devices VALUES($1,$2)',r.id,device);
  }
  const body=JSON.stringify({id:r.id,product:'PrintKit',device,nonce,issued:now,until:Math.min(Number(r.expiry),now+604800)});
  return {data:{body,sig:sign(null,Buffer.from(body),config.key).toString('hex')}};
 }
 if(!/^[a-f0-9]{64}$/.test(config.hash)||!timingSafeEqual(Buffer.from(config.hash),Buffer.from(digest(auth||''))))return denied;
 if(action==='list')return {data:{
  rows:await rows('SELECT id,suffix,expiry::float8 AS expiry,seats,revoked,name,phone,email,note,(SELECT count(*)::int FROM printkit.devices WHERE license=k.id) used FROM printkit.keys k ORDER BY id DESC'),
  events:await rows('SELECT license,action,at::float8 AS at FROM printkit.events ORDER BY id DESC LIMIT 100')
 }};
 let id=d.id,key;
 if(action==='create'){
  key=keygen();
  [{id}]=await rows('INSERT INTO printkit.keys(digest,suffix,expiry,seats) VALUES($1,$2,$3,$4) RETURNING id',digest(key),key.slice(-6),now+86400*int(d.days,36500),int(d.seats,999));
 }else requireValid((await rows('SELECT id FROM printkit.keys WHERE id=$1 FOR UPDATE',int(id,2147483647))).length);
 switch(action){
 case 'edit':case 'create':{
  const name=text(d.name,120),email=text(d.email,160);
  requireValid(name&&(!email||/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)));
  await rows('UPDATE printkit.keys SET name=$2,phone=$3,email=$4,note=$5 WHERE id=$1',id,name,text(d.phone,40),email,text(d.note,800));break;
 }
 case 'renew':await rows('UPDATE printkit.keys SET expiry=greatest(expiry,$2)+$3::bigint WHERE id=$1',id,now,int(d.days,36500)*86400);break;
 case 'lock':case 'unlock':await rows('UPDATE printkit.keys SET revoked=$2 WHERE id=$1',id,Number(action==='lock'));break;
 case 'reset':
  await rows('DELETE FROM printkit.devices WHERE license=$1',id);
  if(d.rotate===true){key=keygen();action='rotate';await rows('UPDATE printkit.keys SET digest=$2,suffix=$3 WHERE id=$1',id,digest(key),key.slice(-6))}
  break;
 default:throw Error('invalid');
 }
 await rows('INSERT INTO printkit.events(license,action,at) VALUES($1,$2,$3)',id,action,now);
 return {data:{id,key}};
}