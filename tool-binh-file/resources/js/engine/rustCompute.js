// Desktop and workers use the local native handler. Wasm is a test reference.
const native = typeof __PRINTKIT_NATIVE__ !== 'undefined' && __PRINTKIT_NATIVE__;
let dataBuffer;
// Reuse exact input only. Never cache a time-budgeted solver or board search.
const cache=new Map();
let cacheBytes=0;
function exchange(op) {
  if(op===4||dataBuffer.length>8192)return send(op);
  const bytes=new Uint32Array(dataBuffer.buffer,0,dataBuffer.length*2);
  let hash=op;
  for(let i=0;i<bytes.length;i++)hash=Math.imul(hash^bytes[i],16777619);
  const hit=cache.get(hash);
  if(hit&&hit.op===op&&hit.bytes.length===bytes.length&&hit.bytes.every((v,i)=>v===bytes[i]))return hit.out;
  const out=send(op);
  const size=bytes.byteLength+out.length*8+128;
  if(cacheBytes+size>16*1024*1024){cache.clear();cacheBytes=0}
  cacheBytes+=size;
  cache.set(hash,{op,bytes:bytes.slice(),out});
  return out;
}
function send(op) {
  const packet=new Uint8Array(8+dataBuffer.byteLength);
  new Uint32Array(packet.buffer,0,2).set([op,dataBuffer.length]);
  packet.set(new Uint8Array(dataBuffer.buffer,0,dataBuffer.byteLength),8);
  return sendPacket(packet);
}
function sendPacket(packet) {
  if(typeof __PRINTKIT_TEST_NATIVE__ !== "undefined")return __PRINTKIT_TEST_NATIVE__(packet);
  const req=new XMLHttpRequest();
  req.open('POST','/compute.bin',false);
  req.setRequestHeader('X-PrintKit','53');
  req.send(packet);
  if(req.status!==200)throw new Error('Không thể tính hình học trong PrintKit Desktop ('+req.status+').');
  return JSON.parse(req.responseText);
}
const enabled = typeof __PRINTKIT_COMPUTE__ !== 'undefined';
const core = enabled ? new WebAssembly.Instance(
  new WebAssembly.Module(Uint8Array.from(atob(__PRINTKIT_COMPUTE__), c => c.charCodeAt(0))),
  {env:{clock_ms:()=>performance.now()}}
).exports : null;
export const useRust = native || enabled;
function input(n) {
  if(native)return dataBuffer=new Float64Array(n);
  const offset=core.floats(n);
  return new Float64Array(core.memory.buffer,offset,n);
}
function result(op) {
  if(native)return exchange(op);
  const n=core.run(op);
  return input(n);
}
export function rustFlatten(commands,points,tolerance) {
  const data=input(1+(commands||points).length*7);
  data[0]=tolerance;
  let i=1;
  for(const c of commands||points){
    const p=commands?c?.to:c;
    if(!Array.isArray(p)||!Number.isFinite(+p[0])||!Number.isFinite(+p[1]))continue;
    const cubic=commands&&c.type==='C';
    if(commands&&!cubic&&c.type!=='M'&&c.type!=='L')continue;
    if(cubic&&(!Array.isArray(c.c1)||!Array.isArray(c.c2)))continue;
    data[i]=+!!cubic;data[i+1]=p[0];data[i+2]=p[1];
    if(cubic){data[i+3]=c.c1[0];data[i+4]=c.c1[1];data[i+5]=c.c2[0];data[i+6]=c.c2[1]}
    i+=7;
  }
  if(i<data.length){if(native)dataBuffer=data.subarray(0,i);else core.floats(i)}
  const flat=result(1), out=[];
  for(let k=0;k<flat.length;k+=2)out.push([flat[k],flat[k+1]]);
  return out;
}
export function rustDistance(a,b,inclusive){
  const data=input(2+2*(a.length+b.length));
  data[0]=a.length;data[1]=+inclusive;
  let i=2;
  for(const poly of [a,b])for(const p of poly){data[i++]=p[0];data[i++]=p[1]}
  return result(2)[0];
}
export function rustSolve(jobs,start,cfg,neighbors,deadline){
  const m=cfg.machine;
  const pair=v=>Array.isArray(v)?v:[v,v];
  let size=14;
  for(let j=0;j<jobs.length;j++)size+=3+jobs[j].requires.length+neighbors[j].length+jobs[j].options.length*9;
  const d=input(size);
  d.set([+(m.mode==='vector'),...pair(m.vMax),...pair(m.accel),m.liftSec,m.knifeRotateSecPerRad,m.feedAxis,m.feedSign===-1?-1:1,m.backFeedSecPerMm,start[0],start[1],jobs.length,0]);
  let k=14;
  for(let j=0;j<jobs.length;j++){
    const {options,requires}=jobs[j], near=neighbors[j];
    d[k++]=options.length;d[k++]=requires.length;d[k++]=near.length;
    d.set(requires,k);k+=requires.length;d.set(near,k);k+=near.length;
    for(const o of options){
      d.set(o.start,k);d.set(o.end,k+2);
      d.set(o.startTan||[0,0],k+4);d.set(o.endTan||[0,0],k+6);
      d[k+8]=o.penalty||0;k+=9;
    }
  }
  d[13]=Math.max(0,deadline-performance.now());
  const r=result(4),order=[],options=[];
  if(!r.length)throw Error('Phụ thuộc lỗ/viền bị vòng lặp — không thể sắp thứ tự cắt.');
  for(let i=1;i<r.length;i+=2){order.push(r[i]);options.push(jobs[r[i]].options[r[i+1]])}
  return {order,options,seconds:r[0]};
}
const packed=new WeakMap();
function pack(mask){
  if(!packed.has(mask)){
    const data=new Uint32Array(3+mask.byShift.reduce((n,sh)=>n+sh.data.length,0));
    data.set([mask.gw,mask.gh,mask.padCells]);
    let p=3;
    for(const sh of mask.byShift){data.set(sh.data,p);p+=sh.data.length}
    packed.set(mask,data);
  }
  return packed.get(mask);
}
export function rustScan(board,tpl,params,candidates){
  const cut=pack(tpl.probeCut), bleed=pack(tpl.probeBleed);
  const size=board.occForCut.length;
  const count=2*size+cut.length+bleed.length;
  // Write the two boards and masks straight into the native frame. The worker
  // may transfer this buffer, so never reuse it or retain views after sending.
  let packet, u;
  if(native){
    const offset=8+8*params.length;
    packet=new Uint8Array(offset+4*count);
    new Uint32Array(packet.buffer,0,2).set([3,params.length]);
    new Float64Array(packet.buffer,8,params.length).set(params);
    u=new Uint32Array(packet.buffer,offset,count);
  }else{
    const offset=core.words(count);
    u=new Uint32Array(core.memory.buffer,offset,count);
  }
  u.set(board.occForCut);u.set(board.occForBleed,size);
  u.set(cut,2*size);u.set(bleed,2*size+cut.length);
  if(!native)input(params.length).set(params);
  const r=native?sendPacket(packet):result(3);
  for(let i=0;i<r.length;i+=3)candidates.push({xMm:r[i],yMm:r[i+1],score:r[i+2],tpl});
  candidates.sort((a,b)=>a.score-b.score);
  if(candidates.length>4)candidates.length=4;
}
export function rustMask(poly,w,h,pad,cell,dilate) {
  const d=input(5+2*poly.length);
  d.set([w,h,pad,cell,dilate]);
  let k=5;
  for(const p of poly){d[k++]=p[0];d[k++]=p[1]}
  return Uint8Array.from(result(5));
}
