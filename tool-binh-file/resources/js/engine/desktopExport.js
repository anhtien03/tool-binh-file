import { buildExportFrame } from './exportFrame.js';
const native=typeof window!=='undefined'&&window.__TAURI_INTERNALS__;
export const desktop=Boolean(native);
let busy=false;
import {licenseSummary} from './licenseSummary.js';
let licenseId;
export function accessDialog(message){
 const dialog=document.createElement('dialog');
 dialog.style.cssText='margin:auto;border:1px solid #ddd;border-radius:16px;padding:24px;max-width:min(390px,90vw);box-shadow:0 18px 64px #0003;color:#17212f';
 const title=document.createElement('strong'), body=document.createElement('p'), close=document.createElement('button');
 const upgrade=/gói|quyền|Admin|Pro/.test(message)&&!message.includes('Báo giá');
 title.textContent=message.includes('lượt')?'Đã hết lượt xuất hôm nay':message.includes('Báo giá')?'Báo giá nội bộ':upgrade?'Yêu cầu nâng cấp':'Chưa thể xuất file';
 body.style.cssText='margin:12px 0 20px;font-size:14px';
 body.textContent=message+(upgrade?' Liên hệ Admin để mở thêm quyền.':'');
 close.textContent='Đóng';
 close.style.cssText='background:#047857;color:white;padding:8px 16px;border-radius:8px;cursor:pointer';
 close.onclick=()=>dialog.close();
 dialog.append(title,body,close);
 if(upgrade&&licenseId){
  const copy=document.createElement('button');
  copy.style.cssText='margin-left:12px;color:#047857;cursor:pointer';
  copy.textContent='Sao chép yêu cầu';
  copy.onclick=async()=>{const request='PK-'+String(licenseId).padStart(4,'0')+' · '+message;
   try{await navigator.clipboard.writeText(request);copy.textContent='Đã sao chép'}catch{body.textContent=request}};
  dialog.append(copy);
 }
 dialog.onclose=()=>dialog.remove();
 document.body.append(dialog);dialog.showModal();
}
let lastRights;
function updateRights(a){
 if(!a?.rights || !a.licenseId)return;
 const previous=lastRights;
 lastRights=a;
 if(!a.online || previous?.licenseId!==a.licenseId)return;
 const old=new Map(previous.rights);
 const added=a.rights.filter(([label,state])=>state==='Được dùng' && ['Đã khóa','Ngoài gói','Tách tờ','1 mẫu/lần'].includes(old.get(label))).map(([name])=>name);
 if(a.quoteOwner&&!previous.quoteOwner)added.push('Báo giá');
 if(!added.length)return;
 document.getElementById('printkit-grants')?.remove();
 const toast=document.createElement('div');
 toast.id='printkit-grants';
 toast.setAttribute('role','status');
 toast.style.cssText='padding:14px 18px;background:#064e40;color:white;border-radius:12px;max-width:min(440px,90vw);font:14px/1.5 system-ui;z-index:10000';
 toast.textContent='Đã mở thêm quyền · '+added.join(', ');
 const panel=document.querySelector('#printkit-rights[open]');
 if(panel)panel.prepend(toast);
 else {toast.style.cssText+=';position:fixed;bottom:110px;left:12px';document.body.append(toast)}
 setTimeout(()=>toast.remove(),10000);
}
const show=a=>{
 updateRights(a);
 if(a?.licenseId)licenseId=a.licenseId;
 let badge=document.getElementById('printkit-license-status');
 if(!badge){
  badge=document.createElement('button');
  badge.id='printkit-license-status';
  badge.style='position:fixed;bottom:6px;left:12px;z-index:9999;background:#064e40;color:white;padding:5px 12px;border-radius:16px;font:12px system-ui;cursor:pointer;box-shadow:0 2px 8px rgba(0,0,0,0.2)';
  badge.title='Xem quyền sử dụng, hạn bản quyền và đồng bộ';
  badge.onclick=async()=>{const account=await refresh();if(account&&!document.querySelector('#printkit-rights[open]'))showRights(account)};
  document.body.append(badge);
 }
 const info=typeof a==='object'&&a?licenseSummary(a):null;
 badge.style.background=info?.warning?'#92400e':'#064e40';
 badge.style.whiteSpace='pre-line';
 badge.style.maxWidth='min(94vw,560px)';
 badge.setAttribute('aria-live','polite');
 const exp=info?' · '+info.status+' · '+info.key+'\n'+info.offline+(info.warning?'\n⚠ '+info.warning:''):'';
 badge.textContent=typeof a==='string'?a:({trial:'Dùng thử · còn '+a.left+'/5 lượt',modules:'Mua lẻ · '+a.modules?.length+' mục',credit:'Free',legacy:'Bản quyền cũ',free:'Free',pro:'Pro',standard:'Standard',business:'Business'})[a.plan]+exp;
};
async function refresh(){
 if(window.syncPrintKitLicense)return window.syncPrintKitLicense();
 try{const a=await native.invoke('account');show(a);return a}catch(e){show(String(e))}
}
function showRights(account){
 const dialog=document.createElement('dialog');
 dialog.id='printkit-rights';
 dialog.style='margin:auto;background:white;color:#17212f;width:min(700px,95vw);max-height:80vh;border:0;border-radius:14px;padding:0;font:14px system-ui;overflow:auto';
 dialog.innerHTML='<div style="position:sticky;top:0;padding:16px;background:#064e40;color:white"><button style="float:right;cursor:pointer">Đóng ×</button><strong>Quyền sử dụng</strong><p style="margin-top:6px;font-size:12px">Xem trước không tốn lượt.</p></div><table style="width:100%;text-align:left;border-collapse:collapse"><thead><tr><th>Chức năng</th><th>Gói hiện tại</th></tr></thead><tbody></tbody></table>';
 const details=document.createElement('div');
 details.style='padding:12px 16px;white-space:pre-line;line-height:1.65;background:#f1f5f9';
 const sync=document.createElement('button');
 sync.id='printkit-sync';
 sync.style.cssText='float:right;margin:10px 12px;padding:8px 12px;color:#047857;background:white;border:1px solid #a7dec8;border-radius:8px;cursor:pointer';
 sync.textContent='Đồng bộ bản quyền';
 sync.onclick=async()=>{
  sync.disabled=true;
  sync.textContent='Đang đồng bộ…';
  const updated=await refresh();
  sync.textContent=!updated?'Thử lại':updated.online?'Đã đồng bộ':'Đang offline · Thử lại';
  sync.disabled=false;
 };
 dialog.querySelector('table').before(sync);
 const render=a=>{
   const info=licenseSummary(a);
   details.textContent=[info.status,info.key,info.offline,info.last,info.warning].filter(Boolean).join('\n');
   dialog.querySelector('table').before(details);
   dialog.querySelector('tbody').replaceChildren();
   for(const [label,state] of a.rights){
    const row=dialog.querySelector('tbody').insertRow();
    for(const value of [label,state])row.insertCell().textContent=value;
   }
   for(const cell of dialog.querySelectorAll('td,th'))cell.style='border-bottom:1px solid #e1e9ee;padding:9px 14px';
 };
 render(account);
 const redraw=e=>{
  if(!e.detail?.rights)return;
  render(e.detail);
  if(!sync.disabled)sync.textContent='Đồng bộ bản quyền';
 };
 window.addEventListener('printkit-license',redraw);
 dialog.querySelector('button').onclick=()=>dialog.close();
 dialog.onclose=()=>{window.removeEventListener('printkit-license',redraw);dialog.remove()};
 const toast=document.getElementById('printkit-grants');
 if(toast){toast.style.position='static';dialog.prepend(toast)}
 document.body.append(dialog);dialog.showModal();
}
if(desktop)window.addEventListener('printkit-license',e=>{if(e.detail?.plan)show(e.detail)});
if(desktop&&!window.syncPrintKitLicense)window.addEventListener('load',refresh,{once:true});
export async function saveFile(name,bytes,feature){
 if(busy)throw Error('Đang lưu một lệnh xuất khác.');
 busy=true;
 try{
  if(!(bytes?.byteLength||bytes?.size))throw Error('File xuất trống.');
  const meta=new TextEncoder().encode(JSON.stringify({job:feature,name:name.replace(/[\\/:*?"<>|]/g,'_')}));
  const data=await buildExportFrame(meta,bytes);
  const {token,cost,account}=await native.invoke('quote_export',data);
  show(account);
  if(cost){
   await native.invoke('cancel_export',{token});
   throw Error('Đã hủy.');
  }
  show(await native.invoke('save_export',{token}));
 }catch(e){
  const err=e instanceof Error?e:new Error(String(e));
  if(!/đã hủy/i.test(err.message))accessDialog(err.message);
  throw err;
 }finally{busy=false}
}
export async function saveAnchor(a,feature){
 if(!desktop)return a.click();
 try{
  const response=await fetch(a.href);
  if(!response.ok)throw Error('Không đọc được dữ liệu xuất.');
  return await saveFile(a.download,await response.blob(),feature);
 }finally{a.remove()}
}
export async function saveBatch(items,feature){
 if(!items.length||items.some(i=>!i.bytes?.byteLength))throw Error('File xuất trống.');
 const name=i=>i.fileName||i.name;
 if(items.length===1)return saveFile(name(items[0]),items[0].bytes,feature);
 const {buildStoreZip}=await import('./rasterSheetExporter.js');
 return saveFile('PrintKit_'+items.length+'_files.zip',buildStoreZip(items.map((i,k)=>({name:(k+1)+'_'+name(i),bytes:i.bytes}))),feature);
}
