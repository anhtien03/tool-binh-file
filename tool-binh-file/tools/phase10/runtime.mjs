const main=typeof document!=='undefined';
const bus=new BroadcastChannel('printkit-profile-10');
const tab=crypto.randomUUID(), clock=()=>performance.timeOrigin+performance.now();
let active=main, seq=0, caller=null, buffer=[], timer=0, dropped=0;
function flush(){
  if(buffer.length)bus.postMessage({events:buffer});
  buffer=[];timer=0;
}
function emit(e){
  if(buffer.length>=4000){dropped++;return}
  buffer.push({...e});
  if(!timer)timer=setTimeout(flush,16);
}
export function begin(name,loc,ref){
  const parent=ref||caller;
  if(main ? !active : !parent)return null;
  const e={tab:parent?.tab||tab,id:tab+':'+(++seq),parent:parent?.id,name,loc,start:clock(),thread:main?'UI':'Worker'};
  if(ref?.sent)e.queue=Math.max(0,e.start-ref.sent);
  emit(e);
  if(ref?.sent){clearTimeout(timer);flush()}
  return e;
}
export function link(e,fn){
  const prev=caller;
  caller=e;
  try{return fn()}finally{caller=prev}
}
export function fail(e){if(e)e.error=true}
export function end(e){if(e){e.end=clock();emit(e)}}
export function dispatch(e){return e?{id:e.id,tab:e.tab,sent:clock()}:null}
export function sync(p,name,fn){
  if(!p)return fn();
  const e=begin(name,p.loc,p);
  try{return link(e,fn)}catch(err){fail(e);throw err}finally{end(e)}
}
export async function step(p,name,fn,page){
  if(!p)return fn();
  const e=begin(name,p.loc,p);
  if(e && page)e.page=page;
  try{return await link(e,fn)}catch(err){fail(e);throw err}finally{end(e)}
}
if(main){
  let frames=0, last=performance.now(), fps=null, raf, observer;
  function frame(t){
    frames++;
    if(t-last>800){fps=Math.round(1000*frames/(t-last));frames=0;last=t}
    raf=requestAnimationFrame(frame);
  }
  function stats(){
    bus.postMessage({tab,active,fps:document.hidden||!active?null:fps,
      mb:performance.memory?Math.round(performance.memory.usedJSHeapSize/1048576):null,
      demo:location.search==='?demo',dropped});
  }
  function record(on){
    active=on;
    cancelAnimationFrame(raf);observer?.disconnect();
    frames=0;last=performance.now();fps=null;
    if(active){
      raf=requestAnimationFrame(frame);
      if(PerformanceObserver.supportedEntryTypes.includes('longtask')){
        observer=new PerformanceObserver(list=>{
          for(const entry of list.getEntries()){
            const start=performance.timeOrigin+entry.startTime;
            emit({tab,id:tab+':'+(++seq),thread:'Browser',name:'Long task',start,end:start+entry.duration});
          }
        });
        observer.observe({type:'longtask'});
      }
    }
    stats();
  }
  bus.onmessage=({data:m})=>{
    if(m.ping)stats();
    if(m.tab===tab&&typeof m.record==='boolean')record(m.record);
  };
  record(true);
  setInterval(stats,900);
  window.addEventListener('keydown',e=>{
    if(e.ctrlKey&&e.shiftKey&&e.code==='F12'){
      e.preventDefault();
      window.open('/graph.html','PrintKitMonitor','popup,width=1150,height=850');
    }
  });
  // Isolated demo tab only. Never operate on a user's workspace.
  if(location.search==='?demo'){
    setTimeout(async()=>{
      const dt=new DataTransfer();
      dt.items.add(new File([await (await fetch('/sample.pdf')).blob()],'sample.pdf',{type:'application/pdf'}));
      const input=document.querySelector('input[type=file][multiple]');
      if(!input)return;
      input.files=dt.files;input.dispatchEvent(new Event('change',{bubbles:true}));
    },1300);
  }
}
