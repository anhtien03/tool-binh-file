const format=t=>new Date(t*1000).toLocaleString('vi-VN',{
 day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false
});
export function licenseSummary(a,now=Date.now()/1000){
 const {expiry,offlineUntil,verifiedAt,online,offlineDays}=a;
 const warnings=[];
 const remaining=expiry-now;
 if(remaining<=0)warnings.push('Key đã hết hạn');
 else if(remaining<=7*86400){
   const days=remaining<=86400?1:remaining<=3*86400?3:7;
   warnings.push('Key còn tối đa '+(days===1?'24 giờ':days+' ngày')+' · Liên hệ gia hạn');
 }
 if(offlineDays!==0&&!online&&offlineUntil<expiry&&offlineUntil-now<=86400)
   warnings.push(offlineUntil<=now?'Hết hạn offline · Kết nối lại':'Offline còn tối đa 24 giờ · Kết nối để xác thực');
 return {
  status:online?'Online':'Offline',
  key:expiry?'Hạn key '+format(expiry):'Chưa có hạn key',
  offline:offlineDays===0?'Yêu cầu Internet':offlineUntil?'Hạn offline '+format(offlineUntil):'Chưa có hạn offline',
  last:verifiedAt?'Xác thực gần nhất '+format(verifiedAt):'',
  warning:warnings.join(' · ')
 };
}
