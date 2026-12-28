import { buildExportFrame } from './exportFrame.js';
const native=typeof window!=='undefined'&&window.__TAURI_INTERNALS__;
export const desktop=Boolean(native);
let busy=false;
import {licenseSummary} from './licenseSummary.js';
const show=a=>{
 let badge=document.getElementById('printkit-license-status');
 if(!badge){
  badge=document.createElement('button');
  badge.id='printkit-license-status';
  badge.style='position:fixed;bottom:6px;left:12px;z-index:9999;background:#064e40;color:white;padding:5px 12px;border-radius:16px;font:12px system-ui;cursor:pointer;box-shadow:0 2px 8px rgba(0,0,0,0.2)';
  badge.title='Xem quyền sử dụng, hạn bản quyền và phí xuất';
  badge.onclick=async()=>{const account=await refresh();if(account)showRights(account)};
  document.body.append(badge);
 }
 const info=typeof a==='object'&&a?licenseSummary(a):null;
 badge.style.background=info?.warning?'#92400e':'#064e40';
 badge.style.whiteSpace='pre-line';
 badge.style.maxWidth='min(94vw,560px)';
 badge.setAttribute('aria-live','polite');
 const exp=info?' · '+info.status+' · '+info.key+'\n'+info.offline+(info.warning?'\n⚠ '+info.warning:''):'';
 badge.textContent=typeof a==='string'?a:({trial:'Dùng thử · còn '+a.left+'/5 lượt',modules:'Mua lẻ · '+a.modules?.length+' mục',credit:a.available+' Credit khả dụng',legacy:'Bản quyền cũ',free:'Free',pro:'Pro',standard:'Standard',business:'Business'})[a.plan]+exp;
};
async function refresh(){
 try{const a=await native.invoke('account');show(a);return a}catch(e){show(String(e))}
}
function showRights(account){
 const dialog=document.createElement('dialog');
 dialog.id='printkit-rights';
 dialog.style='margin:auto;background:white;color:#17212f;width:min(700px,95vw);max-height:80vh;border:0;border-radius:14px;padding:0;font:14px system-ui;overflow:auto';
 dialog.innerHTML='<div style="position:sticky;top:0;padding:16px;background:#064e40;color:white"><button style="float:right;cursor:pointer">Đóng ×</button><strong>Quyền sử dụng và phí xuất</strong><p style="margin-top:6px;font-size:12px">Mỗi lần lưu thành công tính mức cao nhất. Xem trước không tốn lượt.</p></div><table style="width:100%;text-align:left;border-collapse:collapse"><thead><tr><th>Chức năng</th><th>Gói hiện tại</th><th>Giá lẻ</th></tr></thead><tbody></tbody></table>';
 const details=document.createElement('div');
 details.style='padding:12px 16px;white-space:pre-line;line-height:1.65;background:#f1f5f9';
 const info=licenseSummary(account);
 details.textContent=[info.status,info.key,info.offline,info.last,info.warning].filter(Boolean).join('\n');
 dialog.querySelector('table').before(details);
 for(const [label,state,cost] of account.rights){
  const row=dialog.querySelector('tbody').insertRow();
  for(const value of [label,state,cost?cost+' Credit':'Miễn phí'])row.insertCell().textContent=value;
 }
 for(const cell of dialog.querySelectorAll('td,th'))cell.style='border-bottom:1px solid #e1e9ee;padding:9px 14px';
 dialog.querySelector('button').onclick=()=>dialog.close();
 dialog.onclose=()=>dialog.remove();
 document.body.append(dialog);dialog.showModal();
}
if(desktop)window.addEventListener('printkit-license',e=>{if(e.detail?.plan)show(e.detail)});
if(desktop)window.addEventListener('load',refresh,{once:true});
export async function saveFile(name,bytes,feature){
 if(busy)throw Error('Đang lưu một lệnh xuất khác.');
 busy=true;
 try{
  if(!(bytes?.byteLength||bytes?.size))throw Error('File xuất trống.');
  const meta=new TextEncoder().encode(JSON.stringify({job:feature,name:name.replace(/[\\/:*?"<>|]/g,'_')}));
  const data=await buildExportFrame(meta,bytes);
  const {token,cost,account}=await native.invoke('quote_export',data);
  show(account);
  if(cost&&!window.confirm('Xuất '+name+' · '+cost+' Credit. Sau khi lưu thành công còn '+(account.available-cost)+' Credit.')){
   await native.invoke('cancel_export',{token});
   throw Error('Đã hủy.');
  }
  show(await native.invoke('save_export',{token}));
 }catch(e){
  const err=e instanceof Error?e:new Error(String(e));
  window.alert(err.message);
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
