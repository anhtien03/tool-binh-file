import pg from 'pg';
import {createPrivateKey} from 'node:crypto';
import {run,schema} from '../store.mjs';
let pool,ready=false;
export default async function handler(req,res){
 res.setHeader('Cache-Control','no-store');
 const send=(status,data={})=>res.status(status).json(data);
 if(req.method!=='POST')return send(405);
 const {DATABASE_URL,ADMIN_HASH,SIGNING_KEY}=process.env;
 if(!DATABASE_URL||!ADMIN_HASH||!SIGNING_KEY)return send(503);
 let client;
 try{
  const key=createPrivateKey({key:Buffer.from(SIGNING_KEY,'base64'),format:'der',type:'pkcs8'});
  if(key.asymmetricKeyType!=='ed25519')return send(503);
  const d=req.body;
  if(!d||typeof d!=='object'||JSON.stringify(d).length>10000)return send(400);
  const token=req.headers.authorization?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];
  if(!token&&d.action!=='activate')return send(403);
  pool??=new pg.Pool({connectionString:DATABASE_URL,max:3,connectionTimeoutMillis:5000});
  client=await pool.connect();
  await client.query('BEGIN');
  if(!ready){
   await client.query('SELECT pg_advisory_xact_lock(59042739)');
   for(const sql of schema)await client.query(sql);
  }
  const result=await run(client,d.action,d,token,{hash:ADMIN_HASH,key});
  await client.query('COMMIT');ready=true;
  return send(result.status||200,result.data);
 }catch(e){
  if(client)await client.query('ROLLBACK').catch(()=>{});
  return send(e.message==='invalid'?400:503);
 }finally{client?.release()}
}