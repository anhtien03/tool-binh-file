import {readFileSync,writeFileSync,mkdirSync,existsSync} from 'node:fs';
if(!existsSync('../admin.html')) {
 if(!existsSync('public/index.html'))throw Error('Build from licensing/cloud first');
}else{
mkdirSync('public',{recursive:true});
const read=x=>readFileSync('../admin.'+x,'utf8');
writeFileSync('public/index.html',read('html').replace('<button id="new"', '<button id="features" type="button">Quyền theo gói</button><button id="owner" type="button">Key Báo giá</button><button id="offline" type="button">Hạn offline</button><button id="new"').replace('Máy đang ngoại tuyến có thể dùng giấy phép cũ tối đa 7 ngày.', 'Máy ngoại tuyến giữ hạn đã cấp đến khi kết nối lại hoặc hết hạn.').replace('●　Trên máy này','Thử nghiệm cá nhân').replace('</header>','</header><form id="login"><h1>PrintKit Admin</h1><label>Mã quản trị<input type="password" required autocomplete="current-password"></label><button class="primary">Đăng nhập</button><output></output></form>').replace('<main ','<main hidden ').replace('<nav>','<nav hidden>').replace('</strong>','</strong><button id="versions" hidden>Phiên bản</button><button id="logout" hidden>Đăng xuất</button>'));
writeFileSync('public/admin.css',read('css')+'[hidden]{display:none!important}dialog{max-height:92vh;overflow:auto}#modules{border:1px solid #dae5e1;border-radius:8px;padding:12px}#modules label{display:flex;align-items:center;gap:8px}#modules input{width:auto}#login{margin:9vh auto;width:min(390px,92vw);padding:32px;background:white;border-radius:16px}#login input,#login button{width:100%;margin:12px 0}#login output{color:#a12b30}');
let js=read('js').replace('({rows,events}=await','({rows,events,policies={},permissions={},rollout={},quoteOwner=null}=await').replace(/const token=[\s\S]*?history.replaceState[^;]+;/,'let token;').replace("fetch('/api'","fetch('/api/license'").replace('Hãy mở lại từ PrintKit Admin.cmd.','Mã quản trị không đúng.').replaceAll("$('form')","$('dialog form')").replace(/refresh\(\);\s*$/,'');
js=js.replace("let view='keys'", "let policies={},permissions={},rollout={},quoteOwner=null;\nlet view='keys'").replace("code(r.license)","(r.license?code(r.license):'Toàn gói')")
.replaceAll('tối đa 7 ngày.</p>', 'đến hạn offline đã cấp.</p>')
.replace("$('#new').onclick=", "$('#versions').onclick=()=>show('release');$('#features').onclick=()=>show('permissions');$('#owner').onclick=()=>show('quoteOwner');$('#offline').onclick=()=>show('offlinePolicy');\n$('#new').onclick=")
.replace("const actions={","const actions={release:'Lưu phiên bản',offlinePolicy:'Lưu hạn offline',permissions:'Quyền xuất file',quoteOwner:'Lưu key chính',")
.replace('esc(actions[r.action])','esc(actions[r.action]||r.action)')
.replace("['edit','renew',","['edit','permissions',...(r.plan==='trial'?[]:['renew']),")
.replace(" $('#fields').innerHTML=html;",readFileSync('plans.js','utf8')+"\n $('#fields').innerHTML=html;")
.replace("for(const k of ['days','seats'])","if(action!=='permissions'&&d.plan==='modules')d.modules=new FormData(e.target).getAll('modules'); for(const k of ['days','seats','amount'])");
js=js.replace("textContent=action==='edit'", "textContent=action==='permissions'?'Lưu quyền':action==='edit'").replace("notice(actions[action]+", "notice((action==='permissions'?'Lưu quyền':actions[action])+").replace("esc(r.plan)+' · '+r.credits+' Credit","esc(r.plan==='credit'?'Free (bảo lưu)':r.plan)+(r.versions?' · v'+esc(r.versions):'')+(quoteOwner===r.id?' · Báo giá':'')+'")
.replace("const result=await api(", "const result=await api(action==='release'?{action,version:d.version,minimum:d.minimum,pilot:Number(d.pilot)||null,notes:d.notes,enabled:!!d.enabled}:action==='quoteOwner'?{action,id:Number(d.owner)||null}:action==='permissions'?{action,id:r.id,plan:d.plan,rules:Object.fromEntries(Object.entries(d).filter(([k,v])=>k!=='plan'&&v))}:");
writeFileSync('public/admin.js',js+`
$('#logout').onclick=()=>location.reload();
$('#login').onsubmit=async event=>{
 event.preventDefault();
 token=$('#login input').value.trim();
 try{
  ({rows,events,policies={},permissions={},rollout={},quoteOwner=null}=await api({action:'list'}));
  $('#login input').value='';
  $('#login').hidden=true;
  $('main').hidden=$('nav').hidden=$('#versions').hidden=$('#logout').hidden=false;
  render();
 }catch(e){$('#login output').textContent=e.message}
};`);
}