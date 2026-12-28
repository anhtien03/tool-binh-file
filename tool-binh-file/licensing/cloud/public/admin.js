const $=s=>document.querySelector(s);
let token;
const paths={layers:'M2 7l10-5 10 5-10 5zM2 12l10 5 10-5M2 17l10 5 10-5',plus:'M12 4v16M4 12h16',search:'M18 10a8 8 0 1 1-16 0 8 8 0 1 1 16 0M16 16l6 6',refresh:'M21 4v6h-6M3 20v-6h6M21 10a9 9 0 0 0-17-2M3 14a9 9 0 0 0 17 2',key:'M15 14a6 6 0 1 0-5-5l-8 8v5h5v-3h3v-3zM17 7h.1',check:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M7 12l3 3 7-7',clock:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M12 6v6l4 2',lock:'M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3M12 15v2'};
const icon=k=>'<svg viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" fill="none"><path d="'+paths[k]+'"/></svg>';
document.querySelectorAll('[data-icon]').forEach(el=>el.innerHTML=icon(el.dataset.icon));
const esc=v=>String(v??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const date=t=>new Date(t*1000).toLocaleDateString('vi-VN',{day:'2-digit',month:'2-digit',year:'numeric'});
const code=id=>'PK-'+String(id).padStart(4,'0');
const actions={release:'Lưu phiên bản',offlinePolicy:'Lưu hạn offline',permissions:'Quyền xuất file',quoteOwner:'Lưu key chính',reissue:'Cấp lại key',create:'Tạo key',edit:'Sửa thông tin',renew:'Gia hạn',lock:'Khóa key',unlock:'Mở khóa',reset:'Reset máy',rotate:'Reset và đổi key'};
let policies={},permissions={},rollout={},quoteOwner=null;
let view='keys',page=1,rows=[],events=[],timer;
const dialog=$('dialog');
async function api(data){
 const res=await fetch('/api/license',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(data)});
 if(!res.ok)throw Error(res.status===403?'Mã quản trị không đúng.':res.status===400?'Kiểm tra lại thông tin đã nhập.':'Không thể cập nhật dữ liệu.');
 return res.json();
}
function notice(s){clearTimeout(timer);$('#toast').textContent=s;$('#toast').hidden=false;timer=setTimeout(()=>$('#toast').hidden=true,4500)}
async function refresh(){
 try{({rows,events,policies={},permissions={},rollout={},quoteOwner=null}=await api({action:'list'}));render()}
 catch(e){$('#subtitle').textContent=e.message;notice(e.message)}
}
function copyControl(value,label,mask=''){
 return '<button type="button" class="quick-copy" data-copy="'+esc(value)+'" title="'+label+'" aria-label="'+label+' '+esc(value)+'"><span>'+mask+esc(value)+'</span><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><rect x="8" y="8" width="13" height="13" rx="2"/><path d="M15 5V3H3v12h2"/></svg></button>';
}
function render(){
 const people=view==='people',log=view==='log',now=Date.now()/1000;
 $('h1').textContent=log?'Nhật ký thay đổi':people?'Thông tin khách hàng':'Quản lý bản quyền';
 $('#subtitle').textContent=log?'100 thao tác gần nhất trên trang quản trị':people?'Thông tin liên hệ theo từng key':'Theo dõi thời hạn và thiết bị của từng khách hàng';
 const state=r=>r.revoked?'Đã khóa':r.expiry<=now?'Hết hạn':r.used?'Đang dùng':'Chưa dùng';
 const soon=r=>!r.revoked&&r.expiry>now&&r.expiry<=now+604800;
 const matches=(r,f)=>!f||(f==='Sắp hết hạn'?soon(r):state(r)===f);
 $('#stats').innerHTML=['','Đang dùng','Sắp hết hạn','Đã khóa'].map((f,i)=>'<button data-filter="'+f+'"><i>'+icon(['key','check','clock','lock'][i])+'</i><span>'+(i===2?'Còn ≤ 7 ngày':f||'Tổng số key')+'<b>'+rows.filter(r=>matches(r,f)).length+'</b></span></button>').join('');
 $('.tools').hidden=log;$('.tools').style.display=log?'none':'flex';
 const q=$('#q').value.toLowerCase().trim();
 const items=log?events:rows.filter(r=>matches(r,$('#filter').value)&&[code(r.id),r.name,r.phone,r.email,r.suffix].join(' ').toLowerCase().includes(q));
 document.querySelector('table').className=view;
 const pages=Math.max(1,Math.ceil(items.length/8));page=Math.min(pages,page);
 $('#page').textContent=page+' / '+pages;$('#back').disabled=page===1;$('#next').disabled=page===pages;
 $('#total').textContent=items.length+(log?' thao tác':' key');
 $('thead').innerHTML='<tr>'+(log?['Ngày','Giờ','Mã key','Khách hàng','Thao tác / Giao dịch']:people?['Khách hàng','Email','Mã key','Ghi chú','']:['Khách hàng','Mã key','Thiết bị','Hết hạn','Trạng thái','']).map(s=>'<th>'+s+'</th>').join('')+'</tr>';
 $('tbody').innerHTML=items.slice((page-1)*8,page*8).map(r=>{
 if(log)return '<tr><td>'+date(r.at)+'</td><td>'+new Date(r.at*1000).toLocaleTimeString('vi-VN')+'</td><td>'+(r.license?code(r.license):'Toàn gói')+'</td><td>'+esc(r.name||'—')+'</td><td>'+esc(actions[r.action]||r.action)+'</td></tr>';
 const name=r.name||'Chưa gán khách hàng',initials=name.split(/\s+/).slice(-2).map(w=>w[0]).join('').toUpperCase();
 const key=copyControl(code(r.id),'Sao chép mã khách')+
  (r.plan?'<div class="muted">'+esc(r.plan==='credit'?'Free (bảo lưu)':r.plan)+(r.versions?' · v'+esc(r.versions):'')+(quoteOwner===r.id?' · Báo giá':'')+'</div>':'')+
  (r.suffix?'<div class="muted">'+copyControl(r.suffix.slice(-6),'Sao chép 6 ký tự cuối','•••• ')+'</div>':'');
 const color={'Đã khóa':'red','Đang dùng':'green','Chưa dùng':'gray','Hết hạn':'gold'}[state(r)];
 const info=people?[esc(r.email||'—'),key,esc(r.note?.slice(0,30)||'—')]:[key,r.used+' / '+r.seats,date(r.expiry)+(soon(r)?'<div class="muted">Còn '+Math.ceil((r.expiry-now)/86400)+' ngày</div>':''),'<span class="pill '+color+'">'+state(r)+'</span>'];
 return '<tr><td><div class="client"><span class="avatar">'+esc(initials)+'</span><div><b>'+esc(name)+'</b><div class="muted">'+esc(r.phone||'Chưa có SĐT')+'</div></div></div></td><td>'+info.join('</td><td>')+'</td><td><div class="row-actions"><button type="button" class="reissue" data-reissue="'+r.id+'" title="Vô hiệu hóa key cũ và gỡ liên kết tất cả máy">Cấp lại key</button><button data-id="'+r.id+'">'+(people?'Chỉnh sửa':'Quản lý')+'</button></div></td></tr>';
 }).join('')||'<tr><td colspan="6">Chưa có dữ liệu phù hợp.</td></tr>';
}
function switchView(v){view=v;page=1;$('#q').value=$('#filter').value='';document.querySelectorAll('nav button').forEach(b=>b.classList.toggle('on',b.dataset.view===v));render()}
$('nav').onclick=e=>{if(e.target.dataset.view)switchView(e.target.dataset.view)};
$('#stats').onclick=e=>{const b=e.target.closest('button');if(b){switchView('keys');$('#filter').value=b.dataset.filter;render()}};
$('#q').oninput=$('#filter').onchange=()=>{page=1;render()};
$('#reload').onclick=refresh;$('#back').onclick=()=>{page--;render()};$('#next').onclick=()=>{page++;render()};
$('#close').onclick=$('#cancel').onclick=()=>dialog.close();
function show(action,r={}){
 const manage=action==='manage',create=action==='create';
 $('h2').textContent=(manage?'Quản lý':actions[action])+(r.id?' · '+code(r.id):'');
 $('#error').textContent='';$('#save').hidden=manage;$('#save').style.display=manage?'none':'flex';$('#save').textContent=action==='permissions'?'Lưu quyền':action==='edit'?'Lưu thay đổi':actions[action]||'';
 $('#cancel').textContent=manage?'Đóng':'Hủy';
 const days='<label>Số ngày<input name="days" type="number" min="1" max="36500" value="30" required></label>';
 let html='<p>'+esc(r.name||'Chưa gán khách hàng')+' · '+r.used+'/'+r.seats+' máy · Hết hạn '+date(r.expiry)+'</p>';
 if(manage)html+=['edit','permissions',...(r.plan==='trial'?[]:['renew']),r.revoked?'unlock':'lock','reset'].map(a=>'<button type="button" data-act="'+a+'">'+actions[a]+'</button>').join('');
 if(create||action==='edit')html='<label>Tên khách hàng<input name="name" required maxlength="120" value="'+esc(r.name)+'"></label><div class="pair"><label>Số điện thoại<input name="phone" maxlength="40" value="'+esc(r.phone)+'"></label><label>Email<input name="email" type="email" maxlength="160" value="'+esc(r.email)+'"></label></div><label>Ghi chú<textarea name="note" maxlength="800">'+esc(r.note)+'</textarea></label>'+(create?'<div class="pair">'+days+'<label>Số máy<input name="seats" type="number" value="1" min="1" max="999" required></label></div>':'');
 if(action==='renew')html+=days+'<p>Cộng từ ngày hết hạn hoặc từ hôm nay nếu đã hết hạn. Gia hạn giữ nguyên trạng thái khóa.</p>';
 if(action==='reissue')html+='<p>Đang cấp lại key…</p>';
 if(action==='reset')html+='<p>Gỡ tất cả máy. Nếu giữ nguyên key, máy cũ có thể tự kích hoạt lại. Giấy phép ngoại tuyến còn hiệu lực đến hạn offline đã cấp.</p><label><input type="checkbox" name="rotate" checked> Cấp key mới và vô hiệu hóa key cũ</label>';
 if(action==='lock')html+='<p>Ngừng cấp quyền cho tất cả máy khi xác thực lại. Máy ngoại tuyến có thể tiếp tục dùng đến hạn offline đã cấp.</p>';
 if(action==='unlock')html+='<p>Cho phép kích hoạt lại nếu key còn hạn.</p>';
 if(create||action==='edit'){
  const labels={modules:'Mua lẻ theo chức năng',free:'Free',trial:'Dùng thử Pro · 7 ngày · 5 lượt/ngày',credit:'Credit',standard:'Standard',pro:'Pro',business:'Business · 3 máy'};
  if(r.plan!=='credit')delete labels.credit;else labels.credit='Free (bảo lưu số dư)';
  if(r.plan==='legacy')labels.legacy='Key cũ';
  if(!create&&r.plan!=='trial')delete labels.trial;
  html+='<label>Gói sử dụng<select name="plan">'+Object.entries(labels).map(([v,l])=>'<option value="'+v+'" '+(v===(r.plan||'trial')?'selected':'')+'>'+l+'</option>').join('')+'</select></label>';
  const options={grid:'Bình cắt xén',bleed:'Tách tem và bù xén',contour:'CutContour',sticker:'Bình tem và nhân bộ',duplex:'Bình hai mặt',vector:'Đường dao và file máy',check:'Kiểm tra trước khi in',vdp:'Số nhảy và Excel',dieline:'Bao bì 2D',model:'Bao bì 3D'};
  html+='<fieldset id="modules" hidden><legend>Quyền mua lẻ</legend>'+Object.entries(options).map(([id,label])=>'<label><input type="checkbox" name="modules" value="'+id+'" '+((r.modules||[]).includes(id)?'checked':'')+'>'+label+'</label>').join('')+'</fieldset>';
  if(create)html=html.replace('value="30"','value="7" readonly').replace('value="1" min','value="1" readonly min');
  queueMicrotask(()=>{
    const menu=$('#fields select[name=plan]');
    const toggle=()=>$('#modules').hidden=menu.value!=='modules';
    toggle();
    menu.onchange=()=>{
     toggle();
     if(!create)return;
     const days=$('#fields input[name=days]');
     days.readOnly=menu.value==='trial';
     days.value=days.readOnly?7:30;
     $('#fields input[name=seats]').value=menu.value==='business'?3:1;
    };
  });
 }
 if(action==='offlinePolicy'){
   $('h2').textContent='Hạn offline theo gói';
   const labels={trial:'Dùng thử',free:'Free',credit:'Free (bảo lưu)',standard:'Standard',pro:'Pro',business:'Business',modules:'Mua lẻ',legacy:'Key cũ'};
   html='<label>Gói sử dụng<select name="plan">'+Object.entries(labels).map(([v,l])=>'<option value="'+v+'">'+l+'</option>').join('')+'</select></label>'+
    '<label>Số ngày offline<input type="number" name="days" min="0" max="30" step="1" required></label>'+
    '<p>0 yêu cầu kết nối mạng. Mặc định 7 ngày, tối đa 30 ngày và không vượt hạn key. Bản trước V5.4 chỉ nhận đến hạn offline đã cấp.</p><p>Áp dụng cho tất cả key của gói khi xác thực lại. Gói dùng thử cần kết nối khi xuất.</p>';
   queueMicrotask(()=>{
     const menu=$('#fields select[name=plan]');
     menu.onchange=()=>{$('#fields input[name=days]').value=policies[menu.value]??7};
     menu.onchange();
   });
 }
 if(action==='quoteOwner'){
   $('h2').textContent='Key chính cho Báo giá';
   html='<label>Chỉ một key được phép tính giá<select name="owner"><option value="">Khóa cho tất cả</option>'+
    rows.filter(x=>!x.revoked&&x.expiry>Date.now()/1000).map(x=>'<option value="'+x.id+'" '+(x.id===quoteOwner?'selected':'')+'>'+code(x.id)+' · '+esc(x.name)+' · '+esc(x.suffix)+'</option>').join('')+
    '</select></label><p>Thay key sẽ thu hồi quyền của key cũ. Sau khi cấp lại key, hãy chọn lại tại đây. Báo giá cần kết nối Internet.</p>';
 }
 if(action==='permissions'){
   const labels={free:'Free',trial:'Dùng thử',standard:'Standard',pro:'Pro',business:'Business',modules:'Mua lẻ',legacy:'Key cũ'};
   const features={basic:'Xuất cơ bản',contour:'CutContour',mixed:'Nhiều kích thước',split:'Tách nhiều mẫu',individual:'Tách từng tem',nest:'True-Nest',sets:'Nhân bộ',quantity:'Số lượng từng mẫu',duplex:'Hai mặt',vector:'Vector',knife:'Đường dao',route:'Lộ trình dao',vdp:'Số nhảy',stack:'Cut & Stack',png2k:'Ảnh 2K',png4k:'Ảnh 4K',dieline:'Khuôn hộp',model:'Mô hình 3D'};
   $('h2').textContent=r.id?'Quyền riêng · '+code(r.id):'Quyền xuất theo gói';
   html=(r.id?'<strong>'+esc(r.name)+'</strong>':'<label>Gói<select name="plan">'+Object.entries(labels).map(([v,l])=>'<option value="'+v+'">'+l+'</option>').join('')+'</select></label>')+
    '<p>Quyền riêng ưu tiên hơn gói. Hạn mức dùng thử vẫn áp dụng. Lưu trước khi đổi gói.</p><div id="rules" style="max-height:45vh;overflow:auto"></div>';
   queueMicrotask(()=>{
    const menu=$('#fields select[name=plan]');
    const renderRules=()=>{
     const rules=permissions[r.id?'key:'+r.id:menu.value]||{};
     $('#rules').innerHTML=Object.entries(features).map(([k,v])=>'<label style="display:grid;grid-template-columns:1fr 140px;align-items:center;padding:4px">'+v+'<select name="'+k+'"><option value="">'+(r.id?'Theo gói':'Mặc định')+'</option><option value="allow" '+(rules[k]==='allow'?'selected':'')+'>Cho phép</option><option value="deny" '+(rules[k]==='deny'?'selected':'')+'>Khóa</option></select></label>').join('');
    };
    if(menu)menu.onchange=renderRules;
    renderRules();
   });
 }

 if(action==='release'){
   $('h2').textContent='Phiên bản Desktop';
   html='<label>Phiên bản mới<input name="version" required placeholder="5.6.1" value="'+esc(rollout.version||'')+'"></label>'+
    '<label>Tối thiểu để xuất file · để trống nếu tùy chọn<input name="minimum" value="'+esc(rollout.minimum||'')+'"></label>'+
    '<label>Phạm vi<select name="pilot"><option value="">Tất cả khách hàng</option>'+rows.map(x=>'<option value="'+x.id+'" '+(x.id===rollout.pilot?'selected':'')+'>'+code(x.id)+' · '+esc(x.name)+' · '+esc(x.versions||'Chưa rõ')+'</option>').join('')+'</select></label>'+
    '<label>Nội dung cập nhật<textarea name="notes" maxlength="500" rows="4">'+esc(rollout.notes||'')+'</textarea></label>'+
    '<label><input type="checkbox" style="width:auto" name="enabled" '+(rollout.enabled?'checked':'')+'> Cho phép tải và cập nhật</label>'+
    '<p>Đăng EXE đã ký lên GitHub Releases trước khi bật. Bỏ chọn để tạm dừng. Máy ngoại tuyến giữ chính sách đã nhận.</p><code id="asset" style="overflow-wrap:anywhere"></code>';
   queueMicrotask(()=>{
    const version=$('#fields [name=version]');
    version.oninput=()=>$('#asset').textContent='v'+version.value+' / PrintKit-Desktop-V'+version.value+'.exe';
    version.oninput();
   });
 }

 $('#fields').innerHTML=html;
 $('#fields').onclick=e=>{if(e.target.dataset.act)show(e.target.dataset.act,r)};
 if(!dialog.open)dialog.showModal();
 $('dialog form').onsubmit=async e=>{
 e.preventDefault();if(manage||$('#save').disabled)return;
 const d=Object.fromEntries(new FormData(e.target));
 if(action!=='permissions'&&d.plan==='modules')d.modules=new FormData(e.target).getAll('modules'); for(const k of ['days','seats','amount'])if(k in d)d[k]=Number(d[k]);
 $('#save').disabled=$('#cancel').disabled=$('#close').disabled=true;dialog.oncancel=e=>e.preventDefault();
 try{
 const result=await api(action==='release'?{action,version:d.version,minimum:d.minimum,pilot:Number(d.pilot)||null,notes:d.notes,enabled:!!d.enabled}:action==='quoteOwner'?{action,id:Number(d.owner)||null}:action==='permissions'?{action,id:r.id,plan:d.plan,rules:Object.fromEntries(Object.entries(d).filter(([k,v])=>k!=='plan'&&v))}:action==='reissue'?{action:'reset',id:r.id,rotate:true}:{...d,action,id:r.id,rotate:!!d.rotate});
 if(result.key){
 $('h2').textContent='Key mới · '+code(result.id);
 $('#fields').innerHTML='<p>Chỉ hiển thị một lần. Hãy sao chép và lưu key trước khi đóng.</p><input id="secret" readonly aria-label="Key mới"><button type="button" id="copy">Sao chép key</button>';
 if(action==='reissue')$('#fields p').textContent='Đã cấp lại key cho '+r.name+'. Key cũ không thể kích hoạt lại. Các máy cần nhập key mới. Hãy sao chép trước khi đóng vì key chỉ hiển thị một lần.';
 $('#secret').value=result.key;
 $('#copy').onclick=async()=>{try{await navigator.clipboard.writeText(result.key);$('#copy').textContent='Đã sao chép'}catch{$('#secret').select();$('#copy').textContent='Nhấn Ctrl+C để sao chép'}};
 $('#save').style.display='none';$('#cancel').textContent='Đóng';$('dialog form').onsubmit=e=>e.preventDefault();
 }else{dialog.close();notice((action==='permissions'?'Lưu quyền':actions[action])+' thành công')}
 await refresh();
 }catch(e){$('#error').textContent=e.message}
 finally{$('#save').disabled=$('#cancel').disabled=$('#close').disabled=false;dialog.oncancel=null}
 };
}
dialog.onclose=()=>{$('#fields').replaceChildren()};
$('tbody').onclick=async e=>{
 const button=e.target.closest('button');
 if(!button||dialog.open)return;
 if(button.dataset.copy){
  try{await navigator.clipboard.writeText(button.dataset.copy);notice('Đã sao chép '+button.dataset.copy)}
  catch{notice('Không thể sao chép. Hãy cấp quyền truy cập bộ nhớ tạm.')}
  return;
 }
 const row=rows.find(r=>r.id===Number(button.dataset.reissue||button.dataset.id));
 if(!row)return;
 if(button.dataset.reissue){
  show('reissue',row);
  dialog.querySelector('form').requestSubmit();
 }else show(view==='people'?'edit':'manage',row);
};
$('#versions').onclick=()=>show('release');$('#features').onclick=()=>show('permissions');$('#owner').onclick=()=>show('quoteOwner');$('#offline').onclick=()=>show('offlinePolicy');
$('#new').onclick=()=>show('create');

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
};