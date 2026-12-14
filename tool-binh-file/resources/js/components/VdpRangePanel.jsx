import React from 'react';
import { stackGrid, templatePage } from '../engine/vdpRanges';

function StackPreview({rows, pages, sheet, gap, parts, preview}) {
  const groups = [];
  for (const [i,row] of rows.entries()) {
    const size = pages[row[templatePage]];
    if (!size) return <p>Xem từng phôi để tải kích thước trang.</p>;
    const {exactWidth:w,exactHeight:h} = size;
    let run = groups.at(-1);
    if (!run || run.w !== w || run.h !== h) {
      const grid = stackGrid(w,h,sheet,gap);
      const capacity = grid.rows*grid.cols;
      if (!capacity) return <p role="alert">Phôi vượt vùng in. Hãy đổi khổ giấy.</p>;
      run = {w,h,capacity,start:i,length:0};
      groups.push(run);
    }
    run.length++;
  }
  const label = row => 'T' + (row[templatePage]+1) + ' · ' + row.STT;
  return groups.map(({start,length,capacity}) => {
    const depth = Math.ceil(length/capacity);
    return <details key={start}>
      <summary className="cursor-pointer font-semibold text-emerald-800">{capacity} vị trí/tờ · {depth*parts} tờ in · Xem chồng sau cắt</summary>
      <p className="my-1">T = trang phôi. Gom từ trái sang phải, trên xuống dưới. Chưa tính tờ chèn.</p>
      <div className="max-h-40 overflow-auto">
        {Array.from({length:Math.ceil(length/depth)},(_,i) => {
          const first = start+i*depth, last = Math.min(start+length,first+depth)-1;
          return <button key={i} className="block py-1 hover:underline" onClick={() => preview(first)}>
            Chồng {i+1} · {label(rows[first])} → {label(rows[last])}
          </button>;
        })}
      </div>
    </details>;
  });
}

export default function VdpRangePanel({info,pairs,ranges,update,start,plan,useList,setUseList,
  preview,index,applyReference,referenceName,stack,sheet,gap,parts}) {
  if (!info) return null;
  const suggestion = pairs.length ? 'Gợi ý phôi trống · Trang ' + pairs.map(([p]) => p+1).sort((a,b)=>a-b).join(', ')
    : 'Chưa xác định được cặp phôi. Chọn trang thủ công.';
  const control = 'w-full min-w-0 bg-white border border-slate-300 rounded px-1 py-1.5';
  const change = (i, patch) => update(ranges.map((r,j) => i === j ? {...r,...patch} : r));
  return <section className="grid gap-2 p-3 border rounded-lg border-emerald-200 bg-emerald-50 text-xs">
    <button className="font-bold text-emerald-800 text-left" onClick={() => ranges ? update(null) : start()}>
      {ranges ? '← Về trộn theo dòng Excel' : 'Đánh số theo phôi · Cut & Stack'}
    </button>
    <p>{suggestion}{info.numPages>24 && ' (dò 24 trang đầu)'}</p>
    {ranges && <>
      <label className="flex items-center gap-2"><input type="checkbox" checked={useList} onChange={e=>setUseList(e.target.checked)}/>
        Dùng số từ cột STT hoặc cột đầu đã nạp
      </label>
      <div className="grid grid-cols-[1fr_1fr_1fr_24px] gap-1 items-center">
        <span>Phôi</span><span>Từ số</span><span>Đến số</span><span/>
        {ranges.map(({page,from,to},i) => <React.Fragment key={i}>
          <select aria-label={'Phôi '+(i+1)} className={control} value={page} onChange={e=>change(i,{page:Number(e.target.value)})}>
            {Array.from({length:info.numPages},(_,p)=><option key={p} value={p}>T{p+1}</option>)}
          </select>
          {[from,to].map((val,k)=><input key={k} aria-label={(k?'Đến số ':'Từ số ')+(i+1)} inputMode="numeric"
            className={control} value={val} onChange={e=>change(i,{[k?'to':'from']:e.target.value})}/>)}
          <button aria-label={'Xóa khoảng '+(i+1)} disabled={ranges.length===1} onClick={()=>update(ranges.filter((_,j)=>i!==j))}>×</button>
          <button className="col-span-4 text-left text-emerald-800 py-1" disabled={!!plan.error} onClick={()=>preview(plan.offsets[i])}>
            Xem trang {page+1} · {Number(to)>=Number(from) ? Number(to)-Number(from)+1 : 0} tem
            {pairs.some(([,p])=>p===page) && <strong className="text-amber-800"> · Có thể đã có số</strong>}
          </button>
        </React.Fragment>)}
      </div>
      <button className="border bg-white rounded py-1.5" onClick={()=>update([...ranges,{...ranges.at(-1),page:Math.min(info.numPages-1,ranges.at(-1).page+1)}])}>+ Thêm khoảng</button>
      <label className="cursor-pointer text-emerald-800 font-semibold">
        {referenceName || '+ Lấy font và vị trí số từ PDF mẫu'}
        <input className="hidden" type="file" accept=".pdf" aria-label="PDF đối chiếu"
          onChange={e=>{const file=e.target.files[0];e.target.value='';if(file)applyReference(file);}}/>
      </label>
      <p className="text-slate-600">Dùng chung vị trí số cho mọi phôi. Kiểm tra từng trang trước khi xuất.</p>
      {plan.error ? <p role="alert" className="text-red-700">{plan.error}</p> : <>
        <div className="flex justify-between items-center">
          <button disabled={!index} onClick={()=>preview(index-1)}>‹ Trước</button>
          <strong>{index+1}/{plan.rows.length} tem</strong>
          <button disabled={index+1>=plan.rows.length} onClick={()=>preview(index+1)}>Sau ›</button>
        </div>
        {stack && <StackPreview rows={plan.rows} pages={info.pages} sheet={sheet} gap={gap} parts={parts} preview={preview}/>}
      </>}
    </>}
  </section>;
}
