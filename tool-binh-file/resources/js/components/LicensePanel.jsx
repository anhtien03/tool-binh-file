import React,{useEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {licenseSummary} from '../engine/licenseSummary.js';
import {exportInProgress} from '../engine/desktopExport.js';
import './LicensePanel.css';

const labels={free:'Free',trial:'Dùng thử',modules:'Mua lẻ',business:'Business',standard:'Standard',pro:'Pro',legacy:'Bản quyền cũ'};
const message=(a)=>a.online?'Đã đồng bộ':'Đang offline · Dùng quyền đã lưu';
const granted=new Set(['Ngoài gói','Đã khóa','1 mẫu/lần','Tách tờ']);
const newer=(x,y)=>x&&y&&x.localeCompare(y,'en',{numeric:true})>0;
export default function LicensePanel(){
 const [a,set]=useState(window.lastPrintKitAccount);
 const [open,toggle]=useState(false),[note,notify]=useState(''),[query,filter]=useState('');
 const [status,report]=useState(''),[busy,wait]=useState(false),[progress,track]=useState(null);
 const [confirm,ask]=useState(false), [dismiss,hide]=useState('');
 const dialog=useRef(null),previous=useRef(a),announced=useRef('');
 useEffect(()=>{
  const receive=({detail:b})=>{
   if(!b?.rights)return;
   const old=previous.current;
   previous.current=b;set(b);report('');
   if(b.online&&old?.licenseId===b.licenseId&&old){
    const before=new Map(old.rights);
    const added=b.rights.filter(([k,v])=>v==='Được dùng'&&granted.has(before.get(k))).map(([k])=>k);
    if(b.quoteOwner&&!old.quoteOwner)added.push('Báo giá');
    if(added.length)notify('Đã mở thêm quyền · '+added.join(', '));
   }
   if(b.release&&b.release.version!==announced.current){
    announced.current=b.release.version;
    notify('Có PrintKit '+b.release.version+' · Chọn phiên bản trên thanh công cụ để xem');
   }
  };
  window.addEventListener('printkit-license',receive);
  if(window.lastPrintKitAccount)receive({detail:window.lastPrintKitAccount});
  return ()=>window.removeEventListener('printkit-license',receive);
 },[]);
 useEffect(()=>{if(note){const id=setTimeout(()=>notify(''),5000);return ()=>clearTimeout(id)}},[note]);
 useEffect(()=>{if(open)dialog.current?.showModal()},[open]);
 if(!a)return null;
 const info=licenseSummary(a);
 const r=a.release,required=newer(r?.minimum,a.version);
 const active=progress!==null;
 const sync=async check=>{
  wait(true);
  try{
   const b=await window.syncPrintKitLicense();
   report(!b?'Chưa xác thực được.':!b.online||!check?message(b):b.release?'Có phiên bản '+b.release.version:'Bạn đang dùng bản mới nhất.');
   if(check)hide('');
  }finally{wait(false)}
 };
 const install=async()=>{
  if(exportInProgress())return report('Đợi xuất file xong rồi thử lại.');
  const invoke=window.__TAURI_INTERNALS__.invoke;
  report('');track(0);
  const timer=setInterval(()=>invoke('update_progress').then(n=>{if(n>=0)track(p=>p===null?null:n)}).catch(()=>{}),400);
  try{await invoke('install_update',{target:r.version})}
  catch(e){report(String(e));track(null);ask(false)}
  finally{clearInterval(timer)}
 };
 const toast=note&&<div role="status" id="printkit-grants">{note}</div>;
 const rows=a.rights.filter(([label])=>label.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
 const close=()=>{if(!active){toggle(false);ask(false);filter('');report('')}};
 return <>
 <button id="printkit-license-status" title={'Bản quyền và cập nhật · '+info.status+' · '+info.key} onClick={()=>toggle(true)}>
 <span style={{color:a.online?'#059669':'#94a3b8'}}>●</span> {r?'↑ '+r.version:labels[a.plan]||a.plan}{info.warning?' ⚠':''}</button>
 {createPortal(open?<dialog ref={dialog} id="printkit-rights" onCancel={e=>{e.preventDefault();close()}}>
 {toast}
 <header><div><h2>Bản quyền & cập nhật</h2><small>PrintKit Desktop {a.version} · PK-{String(a.licenseId).padStart(4,'0')}</small></div>
 <button disabled={active} onClick={close} aria-label="Đóng">Đóng ×</button></header>
 <section>
 <div className="pkrow"><strong>{labels[a.plan]} · {info.status}{a.plan==='trial'?' · Còn '+a.left+'/5 lượt':''}</strong>
 <button id="printkit-sync" disabled={busy||active} onClick={()=>sync(false)}>Đồng bộ bản quyền</button></div>
 <div className="pkrow"><span>{info.key}</span><span>{info.offline}</span></div>
 <small>{info.last}</small>
 {info.warning&&<div className="pkwarn">{info.warning}</div>}
 </section>
 <section className="pkupdate">
 <div className="pkrow"><strong>{r?'PrintKit '+r.version+(required?' · Cần cập nhật để xuất file':' đã sẵn sàng'):'Phiên bản '+a.version}</strong>
 <button disabled={busy||active} onClick={()=>sync(true)}>Kiểm tra cập nhật</button></div>
 {r&&(required||dismiss!==r.version)&&<>
 <p>{r.notes}</p>
 {active?<><progress max="100" value={progress||undefined}/> Đang tải và xác minh {progress}%</>:confirm?
 <><div className="pkwarn">Ứng dụng sẽ khởi động lại. Hãy lưu tài liệu trước khi tiếp tục.</div>
 <button onClick={()=>ask(false)}>Hủy</button> <button className="pkprimary" disabled={busy||!a.online} onClick={install}>Đã lưu · Cài và khởi động lại</button></>:
 <>{!required&&<button onClick={()=>hide(r.version)}>Để sau</button>} <button className="pkprimary" disabled={busy||!a.online} onClick={()=>ask(true)}>Cập nhật ngay</button></>}
 </>}
 {status&&<p role="status">{status}</p>}
 </section>
 <div className="pkrow pksearch"><strong>Quyền sử dụng</strong><input placeholder="Tìm chức năng" value={query} onChange={e=>filter(e.target.value)}/></div>
 <div className="pklist"><table><tbody>{rows.map(([label,state],i)=><tr key={i}><td>{label}</td><td className={state==='Được dùng'?'pkok':''}>{state}</td></tr>)}</tbody></table>
 {!rows.length&&<p>Không tìm thấy chức năng.</p>}</div>
 </dialog>:toast,document.body)}
 </>;
}
