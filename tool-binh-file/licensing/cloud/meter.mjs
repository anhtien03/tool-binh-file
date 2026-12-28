export const plans=['trial','credit','standard','pro','business','free','modules'];
export const modules=['grid','bleed','contour','sticker','duplex','vector','check','vdp','dieline','model'];
const access={mixed:'grid',split:'bleed',individual:'bleed',contour:'contour',nest:'sticker',sets:'sticker',quantity:'sticker',duplex:'duplex',knife:'vector',vector:'vector',route:'vector',vdp:'vdp',stack:'vdp',dieline:'dieline',model:'model',png2k:'model',png4k:'model'};
export const packs=[20,55,120,250,650];
const rates=new Map(Object.entries({
 basic:0, contour:2, split:2, mixed:2, individual:2, png2k:2,
 nest:3, sets:3, quantity:3, duplex:3, vector:3, knife:3, route:3,
 vdp:3, stack:3, png4k:3, dieline:5, model:5
}));
export const featureCodes=[...rates.keys()];
export async function meter(rows,r,d,now){
 const day=Math.floor((now+25200)/86400);
 const {operation='status',feature,ref,device}=d;
 const id=r.id;
 const trial=r.plan==='trial';
 const snapshot=async(error='')=>{
  const [s]=await rows("SELECT count(*) FILTER(WHERE day=$2)::int AS used,coalesce(sum(cost) FILTER(WHERE state='held'),0)::int AS held FROM printkit.usage WHERE license=$1 AND (state='done' OR (state='held' AND created>$3))",id,day,now-1800);
  return {modules:r.modules,plan:r.plan,credits:r.credits,available:r.credits-s.held,left:trial?Math.max(0,5-s.used):null,expiry:Number(r.expiry)||0,error,operation,ref};
 };
 if(operation==='status')return snapshot();
 if(!['reserve','commit','cancel'].includes(operation)||!/^[a-f0-9]{32}$/.test(ref)||typeof feature!=='string'||feature.length>256||!feature.split('+').every(f=>rates.has(f)))throw Error('invalid');
 const [job]=await rows('SELECT * FROM printkit.usage WHERE license=$1 AND ref=$2',id,ref);
 if(job&&(job.device!==device||job.feature!==feature))throw Error('invalid');
 if(operation==='reserve'){
  if(job)return snapshot('Mã xuất đã sử dụng.');
  const requested=feature.split('+');
  if(requested.some(f=>r.permissions?.[f]==='deny'))return snapshot('Chức năng này đã bị khóa cho tài khoản của bạn.');
  // Grants extend access, without changing credit rates or daily trial limits.
  const features=requested.filter(f=>r.permissions?.[f]!=='allow');
  const rate=Math.max(...requested.map(f=>rates.get(f)));
  if(r.plan==='modules'&&features.some(f=>rates.get(f)>0&&!r.modules.includes(access[f])))return snapshot('Gói mua lẻ chưa có quyền cho bài này.');
  const cost=r.plan==='credit'?rate:0;
  if(features.some(f=>rates.get(f)>0) && (r.plan==='free'||(r.plan==='standard'&&features.some(f=>!['basic','contour'].includes(f)))))return snapshot('Chức năng này cần nâng cấp gói hoặc cấp quyền riêng.');
  const s=await snapshot();
  if(trial&&!s.left)return snapshot('Đã dùng đủ 5 lượt hôm nay. Hạn mức đặt lại lúc 0 giờ Việt Nam.');
  if(cost>s.available)return snapshot('Không đủ Credit. Cần '+cost+' Credit.');
  await rows("INSERT INTO printkit.usage VALUES($1,$2,$3,$4,$5,$6,'held',$7)",id,ref,device,feature,cost,day,now);
 }else{
  const state=operation==='commit'?'done':'cancelled';
  if(job?.state===state)return snapshot();
  if(!job||job.state!=='held')return snapshot('Phiên xuất đã hết hạn.');
  if(state==='done'&&now-job.created>=1800){
   const s=await snapshot();
   if(job.cost>s.available)return snapshot('Cần nạp thêm Credit để đồng bộ lần xuất trước.');
   if(trial&&job.day===day&&!s.left)return snapshot('Chờ ngày tiếp theo để đồng bộ lượt đã lưu.');
  }
  await rows('UPDATE printkit.usage SET state=$3 WHERE license=$1 AND ref=$2',id,ref,state);
  if(state==='done'){
   const before=r.credits;
   if(job.cost)await rows('UPDATE printkit.keys SET credits=credits-$2 WHERE id=$1',id,job.cost);
   r.credits-=job.cost;
   await rows('INSERT INTO printkit.events(license,action,at) VALUES($1,$2,$3)',id,'Xuất '+feature+' · '+job.cost+' Credit ('+before+'→'+r.credits+') · #'+ref.slice(0,8),now);
  }
 }
 return snapshot();
}
