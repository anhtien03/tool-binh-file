import {readFileSync,writeFileSync,mkdirSync,existsSync} from 'node:fs';
if(!existsSync('../admin.html')) {
 if(!existsSync('public/index.html'))throw Error('Build from licensing/cloud first');
}else{
mkdirSync('public',{recursive:true});
const read=x=>readFileSync('../admin.'+x,'utf8');
writeFileSync('public/index.html',read('html').replace('●　Trên máy này','Thử nghiệm cá nhân').replace('</header>','</header><form id="login"><h1>PrintKit Admin</h1><label>Mã quản trị<input type="password" required autocomplete="current-password"></label><button class="primary">Đăng nhập</button><output></output></form>').replace('<main ','<main hidden ').replace('<nav>','<nav hidden>').replace('</strong>','</strong><button id="logout" hidden>Đăng xuất</button>'));
writeFileSync('public/admin.css',read('css')+'[hidden]{display:none!important}dialog{max-height:92vh;overflow:auto}#modules{border:1px solid #dae5e1;border-radius:8px;padding:12px}#modules label{display:flex;align-items:center;gap:8px}#modules input{width:auto}#login{margin:9vh auto;width:min(390px,92vw);padding:32px;background:white;border-radius:16px}#login input,#login button{width:100%;margin:12px 0}#login output{color:#a12b30}');
let js=read('js').replace(/const token=[\s\S]*?history.replaceState[^;]+;/,'let token;').replace("fetch('/api'","fetch('/api/license'").replace('Hãy mở lại từ PrintKit Admin.cmd.','Mã quản trị không đúng.').replaceAll("$('form')","$('dialog form')").replace(/refresh\(\);\s*$/,'');
js=js.replace("const actions={","const actions={topup:'Nạp Credit',")
.replace('esc(actions[r.action])','esc(actions[r.action]||r.action)')
.replace("const key=code(r.id)+","const key=code(r.id)+'<div class=muted>'+esc(r.plan)+' · '+r.credits+' Credit</div>'+")
.replace("['edit','renew',","['edit','topup',...(r.plan==='trial'?[]:['renew']),")
.replace(" $('#fields').innerHTML=html;",readFileSync('plans.js','utf8')+"\n $('#fields').innerHTML=html;")
.replace("for(const k of ['days','seats'])","if(d.plan==='modules')d.modules=new FormData(e.target).getAll('modules'); if(action==='topup')d.ref=paymentId; for(const k of ['days','seats','amount'])");
writeFileSync('public/admin.js',js+`
$('#logout').onclick=()=>location.reload();
$('#login').onsubmit=async event=>{
 event.preventDefault();
 token=$('#login input').value.trim();
 try{
  ({rows,events}=await api({action:'list'}));
  $('#login input').value='';
  $('#login').hidden=true;
  $('main').hidden=$('nav').hidden=$('#logout').hidden=false;
  render();
 }catch(e){$('#login output').textContent=e.message}
};`);
}