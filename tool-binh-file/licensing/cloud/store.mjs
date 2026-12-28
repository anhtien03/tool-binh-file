import {randomBytes, createHash, sign, timingSafeEqual} from 'node:crypto';
const digest=s=>createHash('sha256').update(s).digest('hex');
const requireValid=x=>{if(!x)throw Error('invalid')};
const int=(x,max)=>{requireValid(Number.isInteger(x)&&x>0&&x<=max);return x};
const text=(x,n)=>{requireValid(typeof x==='string'&&x.length<=n);return x.trim()};
const keygen=()=>'PKT-'+randomBytes(20).toString('hex');
import {meter,featureCodes,plans,packs,modules} from './meter.mjs';
const groups=[...plans,'legacy'];
const validVersion=v=>typeof v==='string'&&/^(0|[1-9]\d{0,5})(\.(0|[1-9]\d{0,5})){2}$/.test(v);
const order=v=>v.split('.').map(n=>n.padStart(6,'0')).join('');
export const schema=[
 'CREATE SCHEMA IF NOT EXISTS printkit',
 'CREATE TABLE IF NOT EXISTS printkit.keys(id serial PRIMARY KEY,digest text UNIQUE NOT NULL,suffix text,expiry bigint,seats integer,revoked integer DEFAULT 0,name text,phone text,email text,note text)',
 'CREATE TABLE IF NOT EXISTS printkit.rollout(singleton boolean PRIMARY KEY CHECK(singleton), settings jsonb NOT NULL)',
 'CREATE TABLE IF NOT EXISTS printkit.permissions(scope text PRIMARY KEY, rules jsonb NOT NULL)',
 'CREATE TABLE IF NOT EXISTS printkit.quote_owner(singleton boolean PRIMARY KEY CHECK(singleton), license integer REFERENCES printkit.keys, digest text)',
 'CREATE TABLE IF NOT EXISTS printkit.offline_policy(plan text PRIMARY KEY, days integer NOT NULL CHECK(days BETWEEN 0 AND 30))',
 'CREATE TABLE IF NOT EXISTS printkit.devices(license integer REFERENCES printkit.keys,device text,PRIMARY KEY(license,device))',
 'ALTER TABLE printkit.devices ADD COLUMN IF NOT EXISTS app_version text',
 'CREATE TABLE IF NOT EXISTS printkit.events(id serial PRIMARY KEY,license integer,action text,at bigint)',
 `ALTER TABLE printkit.keys ADD COLUMN IF NOT EXISTS modules text[] NOT NULL DEFAULT '{}', ADD COLUMN IF NOT EXISTS plan text NOT NULL DEFAULT 'legacy', ADD COLUMN IF NOT EXISTS credits integer NOT NULL DEFAULT 0`,
 `CREATE TABLE IF NOT EXISTS printkit.usage(license integer REFERENCES printkit.keys, ref text, device text, feature text, cost integer, day integer, state text, created bigint, PRIMARY KEY(license,ref))`
];
export async function run(db,action,d,auth,config){
 const now=Math.floor(Date.now()/1000);
 const rows=async(sql,...args)=>(await db.query(sql,args)).rows;
 const denied={status:403,data:{}};
 if(action==='activate'){
  const {key,device,nonce}=d;
  requireValid(typeof key==='string'&&/^PKT-[a-f0-9]{40}$/.test(key)&&[device,nonce].every(x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x)));
  const [r]=await rows('SELECT * FROM printkit.keys WHERE digest=$1 FOR UPDATE',digest(key));
  if(!r||r.revoked||r.expiry<=now||(!d.operation&&r.plan!=='legacy'))return denied;
  const devices=await rows('SELECT device FROM printkit.devices WHERE license=$1',r.id);
  if(!devices.some(x=>x.device===device)){
   if(devices.length>=r.seats)return denied;
   await rows('INSERT INTO printkit.devices VALUES($1,$2)',r.id,device);
  }
  if(devices.length>r.seats)return denied;
  const policy=(await rows('SELECT days FROM printkit.offline_policy WHERE plan=$1',r.plan))[0]?.days??7;
  const days=d.leaseVersion===2?policy:Math.min(7,policy);
  const [overrides]=await rows("SELECT COALESCE((SELECT rules FROM printkit.permissions WHERE scope=$1),'{}'::jsonb) || COALESCE((SELECT rules FROM printkit.permissions WHERE scope=$2),'{}'::jsonb) AS rules",r.plan,'key:'+r.id);
  r.permissions=overrides.rules;
  if(r.plan==='credit'&&!config.creditEnabled) {
   r.plan='free';
   if(d.operation==='commit')await rows("UPDATE printkit.usage SET cost=0 WHERE license=$1 AND ref=$2 AND state='held'",r.id,d.ref);
  }
  const account=await meter(rows,r,d,now);
  account.permissions=r.permissions;
  account.quoteOwner=!!(await rows('SELECT 1 FROM printkit.quote_owner WHERE license=$1 AND digest=$2',r.id,r.digest)).length;
  if(validVersion(d.appVersion)){
   await rows('UPDATE printkit.devices SET app_version=$1 WHERE license=$2 AND device=$3 AND app_version IS DISTINCT FROM $1',d.appVersion,r.id,device);
   const release=(await rows('SELECT settings FROM printkit.rollout'))[0]?.settings;
   if(release?.enabled&&(!release.pilot||release.pilot===r.id)&&order(release.version)>order(d.appVersion)){
    account.release=release;
   }
  }
  account.offlineDays=days;
  const body=JSON.stringify({account,id:r.id,product:'PrintKit',device,nonce,issued:now,until:Math.min(Number(r.expiry),now+(days===0?300:days*86400))});
  return {data:{body,sig:sign(null,Buffer.from(body),config.key).toString('hex')}};
 }
 if(!/^[a-f0-9]{64}$/.test(config.hash)||!timingSafeEqual(Buffer.from(config.hash),Buffer.from(digest(auth||''))))return denied;
 if(action==='release'){
  const {version,minimum='',enabled,pilot=null}=d;
  requireValid(typeof enabled==='boolean'&&validVersion(version)&&typeof minimum==='string'&&(!minimum||validVersion(minimum)&&order(minimum)<=order(version)));
  if(pilot!==null)requireValid((await rows('SELECT id FROM printkit.keys WHERE id=$1',int(pilot,2147483647))).length);
  const settings={version,minimum,enabled,pilot,notes:text(d.notes,500)};
  await rows('INSERT INTO printkit.rollout VALUES(true,$1::jsonb) ON CONFLICT(singleton) DO UPDATE SET settings=excluded.settings',JSON.stringify(settings));
  await rows('INSERT INTO printkit.events(license,action,at) VALUES($1,$2,$3)',pilot,(enabled?'Phát hành ':'Tạm dừng ')+version,now);
  return {data:settings};
 }
 if(action==='permissions'){
  const {plan,id,rules}=d;
  requireValid((id==null)!==(plan==null));
  if(id!=null)requireValid((await rows('SELECT id FROM printkit.keys WHERE id=$1',int(id,2147483647))).length);
  else requireValid(groups.includes(plan)&&plan!=='credit');
  requireValid(rules&&typeof rules==='object'&&!Array.isArray(rules));
  for(const [code,state] of Object.entries(rules))requireValid(featureCodes.includes(code)&&['allow','deny'].includes(state));
  const scope=id==null?plan:'key:'+id;
  await rows('INSERT INTO printkit.permissions VALUES($1,$2::jsonb) ON CONFLICT(scope) DO UPDATE SET rules=excluded.rules',scope,JSON.stringify(rules));
  await rows('INSERT INTO printkit.events(license,action,at) VALUES($1,$2,$3)',id??null,'Phân quyền '+scope+' · '+Object.keys(rules).length+' tùy chỉnh',now);
  return {data:{scope}};
 }
 if(action==='quoteOwner'){
  if(d.id===null)await rows('DELETE FROM printkit.quote_owner');
  else{
   const [key]=await rows('SELECT digest FROM printkit.keys WHERE id=$1 AND revoked=0 AND expiry>$2 FOR UPDATE',int(d.id,2147483647),now);
   requireValid(key);
   await rows('INSERT INTO printkit.quote_owner VALUES(true,$1,$2) ON CONFLICT(singleton) DO UPDATE SET license=excluded.license,digest=excluded.digest',d.id,key.digest);
  }
  await rows('INSERT INTO printkit.events(license,action,at) VALUES($1,$2,$3)',d.id,d.id?'Chỉ định key Báo giá':'Tắt Báo giá',now);
  return {data:{id:d.id}};
 }
 if(action==='offlinePolicy'){
  const {plan,days}=d;
  requireValid([...plans,'legacy'].includes(plan)&&Number.isInteger(days)&&days>=0&&days<=30);
  await rows('INSERT INTO printkit.offline_policy(plan,days) VALUES($1,$2) ON CONFLICT(plan) DO UPDATE SET days=excluded.days',plan,days);
  await rows('INSERT INTO printkit.events(license,action,at) VALUES(NULL,$1,$2)', 'Offline '+plan+' · '+days+' ngày',now);
  return {data:{plan,days}};
 }
 if(action==='list')return {data:{
  rollout:(await rows('SELECT settings FROM printkit.rollout'))[0]?.settings??{},
  quoteOwner:(await rows('SELECT q.license FROM printkit.quote_owner q JOIN printkit.keys k ON k.id=q.license AND k.digest=q.digest'))[0]?.license??null,
  permissions:Object.fromEntries((await rows('SELECT scope,rules FROM printkit.permissions')).map(r=>[r.scope,r.rules])),
  policies:Object.fromEntries((await rows('SELECT plan,days FROM printkit.offline_policy')).map(r=>[r.plan,r.days])),
  rows:await rows('SELECT id,(SELECT string_agg(DISTINCT app_version, chr(44)) FROM printkit.devices WHERE license=k.id) versions,modules,plan,credits,suffix,expiry::float8 AS expiry,seats,revoked,name,phone,email,note,(SELECT count(*)::int FROM printkit.devices WHERE license=k.id) used FROM printkit.keys k ORDER BY id DESC'),
  events:await rows('SELECT e.license,e.action,e.at::float8 AS at,k.name FROM printkit.events e LEFT JOIN printkit.keys k ON k.id=e.license ORDER BY e.id DESC LIMIT 100'),
  usage:await rows('SELECT u.license,u.ref,u.feature,u.cost,u.state,u.created::float8 AS at,k.name FROM printkit.usage u LEFT JOIN printkit.keys k ON k.id=u.license ORDER BY u.created DESC LIMIT 100')
 }};
 let id=d.id,key;
 if(action==='create'){
  d.plan??='pro';
  if(d.plan==='trial')d.days=7;
  key=keygen();
  [{id}]=await rows('INSERT INTO printkit.keys(digest,suffix,expiry,seats) VALUES($1,$2,$3,$4) RETURNING id',digest(key),key.slice(-6),now+86400*int(d.days,36500),int(d.seats,999));
 }else requireValid((await rows('SELECT id FROM printkit.keys WHERE id=$1 FOR UPDATE',int(id,2147483647))).length);
 switch(action){
 case 'topup':{
  requireValid(config.creditEnabled===true);
  requireValid(packs.includes(d.amount)&&/^[a-f0-9]{32}$/.test(d.ref));
  const added=await rows("INSERT INTO printkit.usage VALUES($1,$2,'admin','topup',$3,0,'added',$4) ON CONFLICT DO NOTHING RETURNING ref",id,d.ref,d.amount,now);
  if(!added.length)return {data:{id}};
  await rows('UPDATE printkit.keys SET credits=credits+$2 WHERE id=$1',id,d.amount);
  action='Nạp +'+d.amount+' Credit';break;
 }
 case 'edit':case 'create':{
  if(d.plan&&!(action==='edit'&&d.plan==='legacy'&&(await rows('SELECT plan FROM printkit.keys WHERE id=$1',id))[0].plan==='legacy')){
   requireValid(plans.includes(d.plan));
   if(d.plan==='modules'){
    requireValid(Array.isArray(d.modules)&&d.modules.length>0&&d.modules.every(x=>modules.includes(x)));
    await rows('UPDATE printkit.keys SET modules=$2 WHERE id=$1',id,d.modules);
   }
   const [old]=await rows('SELECT plan,expiry FROM printkit.keys WHERE id=$1',id);
   requireValid(action==='create'||d.plan!=='trial'||old.plan==='trial');
   if(old.plan!==d.plan){
    requireValid(d.plan!=='credit'||config.creditEnabled===true);
    if(d.plan!=='business')requireValid((await rows('SELECT 1 FROM printkit.devices WHERE license=$1',id)).length<=1);
    requireValid(!(await rows("SELECT 1 FROM printkit.usage WHERE license=$1 AND state='held' AND created>$2",id,now-1800)).length);
    await rows('UPDATE printkit.keys SET plan=$2,seats=$3 WHERE id=$1',id,d.plan,d.plan==='business'?3:1);
    if(action==='edit')action='Đổi gói '+d.plan;
   }
  }
  const name=text(d.name,120),email=text(d.email,160);
  requireValid(name&&(!email||/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)));
  await rows('UPDATE printkit.keys SET name=$2,phone=$3,email=$4,note=$5 WHERE id=$1',id,name,text(d.phone,40),email,text(d.note,800));break;
 }
 case 'renew':requireValid((await rows('SELECT plan FROM printkit.keys WHERE id=$1',id))[0].plan!=='trial');await rows('UPDATE printkit.keys SET expiry=greatest(expiry,$2)+$3::bigint WHERE id=$1',id,now,int(d.days,36500)*86400);break;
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