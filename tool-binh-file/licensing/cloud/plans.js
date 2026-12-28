 const paymentId=crypto.randomUUID().replaceAll('-','');
 if(action==='topup')html+='<label>Gói nạp · Số dư '+r.credits+' Credit<select name="amount">'+[20,55,120,250,650].map((v,i)=>'<option value="'+v+'">'+[20,50,100,200,500][i]+'.000đ · '+v+' Credit</option>').join('')+'</select></label><p>Chỉ nạp sau khi nhận tiền. Chọn gói Credit trong Sửa thông tin để dùng số dư.</p>';
 if(create||action==='edit'){
  const labels={modules:'Mua lẻ theo chức năng',free:'Free',trial:'Dùng thử Pro · 7 ngày · 5 lượt/ngày',credit:'Credit',standard:'Standard',pro:'Pro',business:'Business · 3 máy'};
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
   const labels={trial:'Dùng thử',free:'Free',credit:'Credit',standard:'Standard',pro:'Pro',business:'Business',modules:'Mua lẻ',legacy:'Key cũ'};
   html='<label>Gói sử dụng<select name="plan">'+Object.entries(labels).map(([v,l])=>'<option value="'+v+'">'+l+'</option>').join('')+'</select></label>'+
    '<label>Số ngày offline<input type="number" name="days" min="0" max="30" step="1" required></label>'+
    '<p>0 yêu cầu kết nối mạng. Mặc định 7 ngày, tối đa 30 ngày và không vượt hạn key. Bản trước V5.4 chỉ nhận đến hạn offline đã cấp.</p><p>Áp dụng cho tất cả key của gói khi xác thực lại. Quy định xuất file bằng Credit và dùng thử vẫn giữ nguyên.</p>';
   queueMicrotask(()=>{
     const menu=$('#fields select[name=plan]');
     menu.onchange=()=>{$('#fields input[name=days]').value=policies[menu.value]??7};
     menu.onchange();
   });
 }