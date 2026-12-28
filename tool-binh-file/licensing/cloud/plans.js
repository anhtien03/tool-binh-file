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
