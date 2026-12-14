import React from 'react';
import { FINISH_MODES } from '../engine/boxMaterials';
import { PkIcon } from './PrintKitUI';

const faces = [
  ['front','Trước','rotateY(0deg)'], ['back','Sau','rotateY(180deg)'],
  ['right','Phải','rotateY(90deg)'], ['left','Trái','rotateY(-90deg)'],
  ['top','Trên','rotateX(90deg)'], ['bottom','Đáy','rotateX(-90deg)'],
];

export function ViewCube({cubeRef, choose}) {
  return <div aria-label="ViewCube" role="group" className="absolute right-2 top-2 z-10 flex h-24 w-24 items-center justify-center" style={{perspective:280}}>
    <div ref={cubeRef} style={{width:52,height:52,transformStyle:'preserve-3d'}}>
      {faces.map(([key,name,rotation])=><button key={key} title={name} aria-label={'Góc '+name}
        className="absolute inset-0 text-[12px] font-bold rounded-[3px] border border-slate-400 text-slate-700 cursor-pointer hover:text-emerald-900 hover:brightness-95"
        style={{transform:rotation+' translateZ(26px)',backfaceVisibility:'hidden',
          background:key==='top'?'#e2f6ee':key==='front'?'#fff':'#e3ebf3'}}
        onClick={()=>choose(key)}>{name}</button>)}
    </div>
    <button title="Về phối cảnh" aria-label="Về phối cảnh" onClick={()=>choose('iso')}
      className="absolute -bottom-1 right-0 rounded-md p-1 bg-white border border-slate-200 text-emerald-800 cursor-pointer"><PkIcon name="cube"/></button>
  </div>;
}

export function FaceEditor({panel, panels, value, patch, upload, select, close}) {
  const slider = (key,title,min,max,unit) => <label className="grid grid-cols-[52px_1fr_44px] gap-1.5 items-center">
    {title}<input type="range" aria-label={title} className="w-full accent-emerald-700" min={min} max={max}
      value={value[key] ?? (key==='scale'?100:0)} onChange={e=>patch({[key]:+e.target.value})}/>
    <span className="text-right tabular-nums">{value[key] ?? (key==='scale'?100:0)}{unit}</span>
  </label>;
  return <div className="absolute z-20 left-2.5 top-2.5 max-h-[calc(100%-20px)] w-60 overflow-auto rounded-xl border border-slate-200 bg-white shadow-lg p-3 grid gap-2 text-xs">
    <div className="flex items-center justify-between"><strong>Mặt ngoài · {panel.w} × {panel.h} mm</strong>
      <button aria-label="Đóng chỉnh mặt" onClick={close} className="p-1 cursor-pointer"><PkIcon name="close"/></button></div>
    <select aria-label="Mặt đang chỉnh" className="rounded-md border border-slate-200 p-1.5 font-semibold" value={panel.id} onChange={e=>select(e.target.value)}>
      {panels.map(p=><option key={p.id} value={p.id}>{p.label}</option>)}
    </select>
    <label className="bg-emerald-50 text-emerald-800 font-semibold rounded-lg px-2 py-2 cursor-pointer truncate text-center">
      {value.name || '+ Ảnh riêng cho mặt này'}
      <input type="file" accept="image/png,image/jpeg,.pdf" aria-label="Ảnh riêng" hidden onChange={e=>{upload(e.target.files[0]);e.target.value='';}}/>
    </label>
    {value.url && <>
      <div className="flex gap-1">
        <select aria-label="Cách đặt ảnh" className="border border-slate-200 rounded-md p-1.5 flex-1" value={value.fit || 'contain'} onChange={e=>patch({fit:e.target.value})}>
          <option value="contain">Vừa ảnh</option><option value="cover">Phủ kín mặt</option>
        </select>
        <button className="rounded-md border px-2 cursor-pointer" onClick={()=>patch({turn:((value.turn||0)+90)%360})}>↻ 90°</button>
      </div>
      {slider('scale','Cỡ ảnh',10,300,'%')}
      {slider('x','Dịch X',-100,100,'%')}
      {slider('y','Dịch Y',-100,100,'%')}
      <button className="text-rose-700 cursor-pointer" onClick={()=>patch({url:null,name:''})}>Gỡ ảnh riêng</button>
    </>}
    <select aria-label="Gia công riêng" className="rounded-md border border-slate-200 p-1.5" value={value.finish||''} onChange={e=>patch({finish:e.target.value})}>
      <option value="">Theo gia công toàn hộp</option>
      {Object.entries(FINISH_MODES).map(([k,f])=><option key={k} value={k}>{f.name}</option>)}
    </select>
    <button onClick={close} className="bg-emerald-700 rounded-lg py-2 font-semibold text-white cursor-pointer">Xong</button>
  </div>;
}

export function CollisionReport({report,panels,jump,close}) {
  const label = id=>panels.find(p=>p.id===id)?.label || id;
  return <div className="absolute z-20 left-2.5 top-2.5 bg-white w-64 rounded-xl border shadow-md border-slate-200 p-3 max-h-[calc(100%-20px)] overflow-auto">
    <div className="flex items-center justify-between"><strong>Kiểm tra tai gấp</strong>
      <button aria-label="Đóng kiểm tra" className="cursor-pointer" onClick={close}><PkIcon name="close"/></button></div>
    <p className="py-2 text-slate-500">Quét mỗi 1% độ gập · Ngưỡng 0,04 mm</p>
    {!report.length && <p>Chưa thấy tai giao nhau tại các bước đã quét.</p>}
    {report.map(hit=><button key={hit.ids.join(':')} onClick={()=>jump(hit)}
      className="w-full text-left rounded-lg p-2 mb-1 bg-orange-50 hover:bg-orange-100 cursor-pointer text-orange-900">
      <strong>{label(hit.ids[0])} × {label(hit.ids[1])}</strong>
      <div>{hit.closed?'Còn giao khi đóng':'Trong lúc gập'} · Xem {hit.step}% →</div>
    </button>)}
    <p className="text-[11px] mt-1 text-slate-500">Bỏ qua cặp chung nếp gấp. Chưa tính độ uốn của giấy. Kiểm tra lại trên mẫu thật.</p>
  </div>;
}
