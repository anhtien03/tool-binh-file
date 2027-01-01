import { buildExportFrame } from './exportFrame.js';
const native=typeof window!=='undefined'&&window.__TAURI_INTERNALS__;
export const desktop=Boolean(native);
let busy=false;
export const exportInProgress=()=>busy;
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
if(desktop)window.addEventListener('printkit-license',e=>{licenseId=e.detail?.licenseId});
function show(a){
 if(a?.licenseId)licenseId=a.licenseId;
 if(a?.rights)window.dispatchEvent(new CustomEvent('printkit-license',{detail:a}));
}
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
 // Each archive member must stay a single filename, even with imported labels.
 const name=i=>String(i.fileName||i.name||'output').replace(/[\\/:*?"<>|\u0000-\u001f\u202a-\u202e\u2066-\u2069]/g,'_');
 if(items.length===1)return saveFile(name(items[0]),items[0].bytes,feature);
 const {buildStoreZip}=await import('./rasterSheetExporter.js');
 return saveFile('PrintKit_'+items.length+'_files.zip',buildStoreZip(items.map((i,k)=>({name:(k+1)+'_'+name(i),bytes:i.bytes}))),feature);
}
