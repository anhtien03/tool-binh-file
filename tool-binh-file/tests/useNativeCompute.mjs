import {Worker,workerData,isMainThread,parentPort} from 'node:worker_threads';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const buf=isMainThread?new SharedArrayBuffer(32*1024*1024):workerData;
const state=new Int32Array(buf,0,2);
if(isMainThread){
 const w=new Worker(new URL(import.meta.url),{workerData:buf,execArgv:[]});
 w.unref();
 globalThis.__PRINTKIT_NATIVE__=true;
 globalThis.__PRINTKIT_TEST_NATIVE__=packet=>{
   Atomics.store(state,0,0);
   w.postMessage(packet,[packet.buffer]);
   if(Atomics.wait(state,0,0,30000)==='timed-out'||state[0]!==1)throw Error('Native compute failed');
   return new Float64Array(buf,8,state[1]).slice();
 };
}else{
 const child=spawn(fileURLToPath(new URL('../src-tauri/target/nativeHarness.exe',import.meta.url)),[],{stdio:['pipe','pipe','inherit'],windowsHide:true});
 const signal=v=>{Atomics.store(state,0,v);Atomics.notify(state,0)};
 child.on('exit',()=>signal(-1));
 parentPort.on('message',p=>{
   const len=Buffer.alloc(4);
   len.writeUInt32LE(p.length);
   child.stdin.write(len);child.stdin.write(p);
 });
 let data=Buffer.alloc(0);
 child.stdout.on('data',b=>{
   data=Buffer.concat([data,b]);
   if(data.length<4||data.length<4+data.readUInt32LE()*8)return;
   state[1]=data.readUInt32LE();
   new Uint8Array(buf,8).set(data.subarray(4));
   data=Buffer.alloc(0);
   signal(1);
 });
}