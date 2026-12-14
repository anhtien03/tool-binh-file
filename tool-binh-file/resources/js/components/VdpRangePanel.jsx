import React from 'react';
import { templatePage } from '../engine/vdpRanges';

export default function VdpRangePanel({info,pairs,ranges,update,start,plan,useList,setUseList,
  preview,index,applyReference,stack,summary,layout,active,error,sourceName,upload}) {
  if (!info) return null;
  const control = 'w-full min-w-0 bg-white border border-slate-300 rounded px-1.5 py-1.5 focus:border-emerald-600';
  if (!ranges) return <button onClick={start} className="text-left rounded-lg p-3 bg-emerald-50 border border-emerald-200 text-xs">
    <strong className="block text-emerald-800">Đánh số theo phôi · Cut & Stack →</strong>
    {pairs.length ? 'Gợi ý '+pairs.length+' cặp mẫu và phôi trống' : 'Chọn trang và khoảng số thủ công'}
    {info.numPages>24 && ' · Dò 24 trang đầu'}
  </button>;
  const change = (i,patch) => update(ranges.map((r,j)=>i===j ? {...r,...patch} : r),i);
  const {sample,box,reference} = layout.current;
  const label = row => 'T'+(row[templatePage]+1)+' · '+row.STT;
  return <section className="grid gap-2.5 text-xs">
    <div className="flex justify-between items-center">
      <strong>Phôi & khoảng số</strong>
      <button onClick={()=>update(null)} className="text-emerald-800">← Trộn theo dòng</button>
    </div>
    <div className="flex gap-2 items-center">
      <label className="flex gap-2 items-center min-w-0 grow">
        <input type="checkbox" checked={useList} onChange={e=>setUseList(e.target.checked)}/>
        <span className="truncate" title={sourceName}>{useList ? sourceName || 'Dùng danh sách đã nhập' : 'Dùng số từ danh sách'}</span>
      </label>
      <label className="cursor-pointer text-emerald-800 font-semibold">
        {sourceName?'Đổi file':'Nạp Excel'}
        <input className="hidden" type="file" accept=".xlsx,.csv,.txt" onChange={e=>{const file=e.target.files[0];e.target.value='';if(file)upload(file);}}/>
      </label>
    </div>
    {ranges.map(({page,from,to},i)=>{
      const pair = pairs.find(([blank])=>blank===page);
      const wrong = pairs.find(([,source])=>source===page);
      const count = from && to && +to>=+from ? +to- +from+1 : 0;
      return <div key={i} className={'rounded-lg border p-2 '+(wrong?'border-amber-500 bg-amber-50':active===i?'border-emerald-600 bg-emerald-50':'border-slate-200')}>
        <div className="flex gap-2 items-center mb-1.5">
          <button className="flex items-center text-left gap-2 grow" aria-pressed={active===i}
            onClick={()=>update(ranges,i)}>
            <img src={info.pages[pair?.[1] ?? page]?.dataUrl} alt="" className="w-14 rounded border border-slate-200"/>
            <span><strong className="block">{pair ? 'Mẫu '+(pair[1]+1)+' → ' : ''}Phôi {page+1}</strong>
              <span className="text-slate-600">{count} tem · {active===i?'Đang chỉnh':'Xem phôi'}</span>
            </span>
          </button>
          <button aria-label={'Xóa khoảng '+(i+1)} hidden={ranges.length===1} className="w-6 h-6 text-slate-500" onClick={()=>update(ranges.filter((_,j)=>i!==j),Math.max(0,i-1))}>×</button>
        </div>
        <div className="grid grid-cols-3 gap-2">
          <label>Trang<select aria-label={'Phôi '+(i+1)} className={control} value={page} onChange={e=>change(i,{page:Number(e.target.value)})}>
            {Array.from({length:info.numPages},(_,p)=><option key={p} value={p}>{p+1}</option>)}
          </select></label>
          {[from,to].map((val,k)=><label key={k}>{k?'Đến số':'Từ số'}
            <input aria-label={(k?'Đến số ':'Từ số ')+(i+1)} inputMode="numeric" className={control} value={val}
              onChange={e=>change(i,{[k?'to':'from']:e.target.value})}/></label>)}
        </div>
        {wrong && <button className="mt-2 font-bold text-amber-900" onClick={()=>change(i,{page:wrong[0]})}>Đã có số · Dùng phôi {wrong[0]+1} →</button>}
      </div>;
    })}
    <button className="border border-dashed border-slate-300 rounded py-1.5" onClick={()=>update([...ranges,{...ranges.at(-1),page:Math.min(info.numPages-1,ranges.at(-1).page+1)}],ranges.length)}>+ Thêm khoảng</button>
    {!error && <div className="flex justify-between items-center">
      <button disabled={!index} onClick={()=>preview(index-1)}>‹ Trước</button>
      <strong>{index+1} / {plan.rows.length} tem</strong>
      <button disabled={index+1>=plan.rows.length} onClick={()=>preview(index+1)}>Sau ›</button>
    </div>}
    <div className="grid gap-1.5 rounded-lg bg-slate-50 p-2.5">
      <strong>Định dạng riêng · Phôi {ranges[active].page+1}</strong>
      {sample!=null && <div className="flex justify-between items-center">
        <button className="text-emerald-800 font-semibold" aria-pressed={layout.compare} onClick={()=>layout.setCompare(!layout.compare)}>
          {layout.compare?'Ẩn mẫu':'Xem chồng mẫu'} {sample+1}
        </button>
        {box && <button className="text-emerald-800" onClick={layout.reset}>Căn lại</button>}
      </div>}
      <p className="text-slate-600">{reference ? reference.name : box ? 'Đã căn theo vùng số mẫu. Có thể đổi font thay thế bên dưới.' : 'Chọn font và căn số thủ công.'}</p>
      <label className="cursor-pointer text-emerald-800">
        {reference ? 'Đổi PDF đối chiếu' : 'Dùng PDF đối chiếu khác'}
        <input className="hidden" type="file" accept=".pdf" aria-label="PDF đối chiếu"
          onChange={e=>{const file=e.target.files[0];e.target.value='';if(file)applyReference(file);}}/>
      </label>
    </div>
    {stack && !error && summary.groups.map(({start,length,capacity,depth})=>
      <details key={start}>
        <summary className="cursor-pointer font-semibold text-emerald-800">{capacity} vị trí/tờ · Xem chồng sau cắt</summary>
        <p className="my-1">T = trang phôi. Gom từ trái sang phải, trên xuống dưới.</p>
        <div className="max-h-40 overflow-auto">
          {Array.from({length:Math.ceil(length/depth)},(_,i)=>{
            const first=start+i*depth,last=Math.min(start+length,first+depth)-1;
            return <button key={i} className="block py-1 hover:underline" onClick={()=>preview(first)}>
              Chồng {i+1} · {label(plan.rows[first])} → {label(plan.rows[last])}
            </button>;
          })}
        </div>
      </details>)}
  </section>;
}
