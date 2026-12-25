export const rates={basic:0,contour:2,split:2,mixed:2,individual:2,png2k:2,nest:3,sets:3,quantity:3,duplex:3,vector:3,knife:3,route:3,vdp:3,stack:3,png4k:3,dieline:5,model:5};
export function highest(...features){
 const list=[...new Set(features.filter(Boolean).flatMap(f=>f.split('+')))];
 if(list.some(f=>!Object.hasOwn(rates,f)))throw Error('Chưa xác định quyền xuất');
 return list.filter(f=>rates[f]).sort().join('+')||'basic';
}

export function contourFeature({original,fill,individual,split,vector,thru}){
 return highest(!original&&'contour',fill&&(individual?'individual':'contour'),
   split&&'split',vector&&'vector',thru&&'knife');
}
export function imposeFeature({sources=[],role='print',sticker,stack,mixed,nest,sets,quantity,duplex,knife,optimized,vector}={}){
 return highest(...sources,stack&&'stack',mixed&&'mixed',
  sticker&&nest&&'nest',sticker&&sets&&'sets',sticker&&quantity&&'quantity',
  sticker&&duplex&&'duplex',sticker&&knife&&'knife',
  sticker&&optimized&&['ai','ai_cut_only','pair','package'].includes(role)&&'route',
  (role==='svg'||vector)&&'vector');
}
export const numberingFeature=(count,stack=false)=>highest(stack&&'stack',count>1&&'vdp');
export const pngFeature=size=>Number(size)>2048?'png4k':'png2k';
export function price(feature){
 const fees=feature.split('+').map(f=>rates[f]);
 if(!fees.every(Number.isFinite))throw Error('Thiếu quyền xuất');
 return Math.max(...fees);
}
const moduleOf={mixed:'grid',split:'bleed',individual:'bleed',contour:'contour',nest:'sticker',sets:'sticker',quantity:'sticker',duplex:'duplex',knife:'vector',vector:'vector',route:'vector',vdp:'vdp',stack:'vdp',dieline:'dieline',model:'model',png2k:'model',png4k:'model'};
export function checkPlan(a,feature){
 const cost=price(feature);
 if(cost&&(a.plan==='free'||(a.plan==='standard'&&feature!=='contour')))throw Error(feature.includes('mixed')?'Hãy tách tờ theo kích thước hoặc dùng Pro / Credit.':'Cần gói Pro hoặc Credit để xuất chức năng này.');
 if(a.plan==='modules'&&feature.split('+').some(f=>rates[f]&&!a.modules?.includes(moduleOf[f])))throw Error('Gói mua lẻ chưa bao gồm chức năng này.');
 if(a.plan==='trial'&&!a.left)throw Error('Đã dùng hết 5 lượt hôm nay. Đặt lại lúc 0 giờ Việt Nam.');
 if(a.plan==='credit'&&a.available<cost)throw Error('Cần '+cost+' Credit. Số dư khả dụng '+a.available+'.');
 return cost;
}

// A null code is a preview or input action and must not consume trial quota.
export const catalog=[
  ["Bình theo lưới", "basic"],
  ["Danh thiếp", "basic"],
  ["Căn lề và dấu xén", "basic"],
  ["Cùng kích thước", "basic"],
  ["Khác kích thước", imposeFeature({mixed:true})],
  ["Tối ưu số lượng từng mẫu", imposeFeature({sticker:true,quantity:true})],
  ["Nhập ảnh PNG, JPG", null],
  ["Nhập PDF có CutContour", null],
  ["Tách mẫu từ một trang · Nhiều mẫu", "split"],
  ["Tạo đường bế tự động", contourFeature({})],
  ["Bù xén một màu", contourFeature({original:true,fill:true})],
  ["Bù xén riêng từng mẫu", contourFeature({fill:true,individual:true,original:true})],
  ["Xếp lưới và xoay 90°", "basic"],
  ["Xếp tổ ong", "basic"],
  ["True-Nest", imposeFeature({sticker:true,nest:true})],
  ["Nhân đủ bộ", imposeFeature({sticker:true,sets:true})],
  ["Số mặt in tem · Hai mặt", imposeFeature({sticker:true,duplex:true})],
  ["Xuất PDF có đường bế · Tạo mới · giữ nguyên nét có sẵn miễn phí", "contour"],
  ["Bế rớt và hai loại dao", imposeFeature({sticker:true,knife:true})],
  ["Xuất SVG và DXF", imposeFeature({role:'svg'})],
  ["Mô phỏng thứ tự cắt", null],
  ["Tối ưu đường chạy", imposeFeature({sticker:true,role:'package',optimized:true})],
  ["Đường bế tự giao", null],
  ["Kiểm tra tờ đã bình", null],
  ["Xem vị trí lỗi", null],
  ["Đánh số liên tiếp · Nhiều dãy", numberingFeature(2)],
  ["Nhập bảng Excel", "vdp"],
  ["Căn số theo mẫu PDF", "vdp"],
  ["Cut & Stack", numberingFeature(1,true)],
  ["Xem khuôn 2D", null],
  ["Bình nhiều khuôn", "dieline"],
  ["Gập hộp 3D và ViewCube", null],
  ["Chỉnh thiết kế từng mặt", null],
  ["X-Ray và va chạm", null],
  ["Cán màng, ép kim, UV", null],
  ["Xuất PNG 4K", pngFeature(4096)],
  ["Xuất mô hình GLB", "model"],
  ["Xuất PDF khuôn 1:1", "dieline"],
  ["Xuất PNG 2K", pngFeature(2048)],
  ["PDF cơ bản", "basic"],
];
