import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

const TRAVEL_COLOR = '#64748b';
const SEEK_STEPS = 10000;

export default function StickerToolpathPreview({ paths, widthMm, heightMm, onClose }) {
  const dialogRef = useRef(null);
  const pathRefs = useRef([]);
  const [timeline, setTimeline] = useState([]);
  const [distance, setDistance] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);

  const subpaths = useMemo(() => paths.flatMap((path) =>
    path.d.split(/(?=M )/).filter(Boolean).map((d) => ({ ...path, d }))
  ), [paths]);

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  useLayoutEffect(() => {
    const nextTimeline = [];
    let elapsed = 0;
    let previousEnd = null;
    for (let index = 0; index < subpaths.length; index++) {
      const path = pathRefs.current[index];
      const length = path.getTotalLength();
      if (!(length > 0)) continue;
      const start = path.getPointAtLength(0);
      const end = path.getPointAtLength(length);
      if (previousEnd) {
        const travel = Math.hypot(start.x - previousEnd.x, start.y - previousEnd.y);
        if (travel > 0.001) {
          nextTimeline.push({ index, travel: true, from: previousEnd, to: start, start: elapsed, end: elapsed + travel / 2 });
          elapsed += travel / 2;
        }
      }
      nextTimeline.push({ index, path, start: elapsed, end: elapsed + length });
      elapsed += length;
      previousEnd = end;
    }
    setTimeline(nextTimeline);
    setDistance(0);
    setPlaying(false);
  }, [subpaths]);

  const total = timeline.at(-1)?.end ?? 0;
  useEffect(() => {
    if (!playing || !total) return;
    let frame;
    let lastTime;
    const advance = (time) => {
      const delta = lastTime === undefined ? 0 : Math.min(time - lastTime, 50);
      lastTime = time;
      setDistance((previous) => Math.min(total, previous + delta * speed * 0.12));
      frame = requestAnimationFrame(advance);
    };
    frame = requestAnimationFrame(advance);
    return () => cancelAnimationFrame(frame);
  }, [playing, speed, total]);

  const finished = total > 0 && distance >= total;
  useEffect(() => {
    if (finished) setPlaying(false);
  }, [finished]);

  const segment = timeline.find((step) => distance < step.end) || timeline.at(-1);
  const progress = segment ? Math.max(0, Math.min(1, (distance - segment.start) / (segment.end - segment.start))) : 0;
  const current = subpaths[segment?.index];
  const point = segment?.travel
    ? { x: segment.from.x + (segment.to.x - segment.from.x) * progress, y: segment.from.y + (segment.to.y - segment.from.y) * progress }
    : segment?.path.getPointAtLength(distance - segment.start);
  const activeColor = segment?.travel ? TRAVEL_COLOR : current?.color;

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="sticker-toolpath-title"
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      className="m-auto w-[calc(100%_-_1rem)] max-w-[44rem] max-h-[94dvh] overflow-auto rounded-xl border border-slate-200 bg-white p-0 text-slate-900 shadow-2xl backdrop:bg-slate-950/55"
    >
      <header className="flex items-center justify-between gap-4 border-b border-slate-200 px-4 py-3">
        <div>
          <h2 id="sticker-toolpath-title" className="text-sm font-bold">Mô phỏng đường bế</h2>
          <p className="mt-0.5 text-xs text-slate-600">Thứ tự tối ưu trong file bế SVG/DXF</p>
        </div>
        <button type="button" onClick={onClose} className="rounded-md border border-slate-200 px-3 py-1.5 text-xs font-semibold hover:bg-slate-50">Đóng</button>
      </header>
      <div className="flex justify-center bg-slate-100 p-4">
        <svg
          viewBox={`0 0 ${widthMm} ${heightMm}`}
          role="img"
          aria-label="Vị trí đầu dao trên tờ in"
          className="block h-[min(55dvh,31rem)] w-auto max-w-full"
        >
          <rect width={widthMm} height={heightMm} fill="white" stroke="#cbd5e1" vectorEffect="non-scaling-stroke" />
          <g fill="none" strokeWidth="1.25">
            {subpaths.map(({ d, color }, index) => (
              <path key={index} ref={(node) => { pathRefs.current[index] = node; }} d={d} stroke={color} opacity=".28" vectorEffect="non-scaling-stroke" />
            ))}
          </g>
          <g fill="none" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            {timeline.map((step) => {
              if (step.travel || step.start >= distance) return null;
              const fraction = Math.min(1, (distance - step.start) / (step.end - step.start));
              const { d, color } = subpaths[step.index];
              return <path key={step.index} d={d} pathLength="1" strokeDasharray={fraction < 1 ? `${fraction} 1` : undefined} stroke={color} vectorEffect="non-scaling-stroke" />;
            })}
            {segment?.travel && (
              <line x1={segment.from.x} y1={segment.from.y} x2={segment.to.x} y2={segment.to.y} stroke={TRAVEL_COLOR} strokeDasharray="4 5" vectorEffect="non-scaling-stroke" />
            )}
          </g>
          {point && (
            <g transform={`translate(${point.x},${point.y})`} stroke={activeColor} strokeWidth="2">
              <path d="M -3 0 H 3 M 0 -3 V 3" vectorEffect="non-scaling-stroke" />
              <circle r="2" fill={segment.travel ? 'white' : activeColor} vectorEffect="non-scaling-stroke" />
            </g>
          )}
        </svg>
      </div>
      <div className="space-y-3 border-t border-slate-200 px-4 py-3">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <button
            type="button"
            disabled={!total}
            onClick={() => {
              if (finished) setDistance(0);
              setPlaying(!playing);
            }}
            className="min-w-24 rounded-md bg-emerald-700 px-3 py-2 font-semibold text-white hover:bg-emerald-800 disabled:opacity-40"
          >
            {playing ? 'Tạm dừng' : finished ? 'Chạy lại' : 'Chạy'}
          </button>
          <button type="button" onClick={() => { setPlaying(false); setDistance(0); }} className="rounded-md border border-slate-200 px-3 py-2 font-semibold hover:bg-slate-50">Về đầu</button>
          <select aria-label="Tốc độ mô phỏng" value={speed} onChange={(event) => setSpeed(Number(event.target.value))} className="rounded-md border border-slate-200 bg-white px-2 py-2">
            {[0.5, 1, 2, 4, 8].map((rate) => <option key={rate} value={rate}>{rate}×</option>)}
          </select>
          <output className="ml-auto font-semibold" style={{ color: finished ? '#334155' : activeColor }}>
            {!segment ? 'Không có đường bế trong SVG' : finished ? 'Hoàn tất' : `${segment.travel ? 'Nhấc dao' : 'Đang bế'} · ${segment.index + 1}/${subpaths.length}`}
          </output>
        </div>
        <input
          type="range"
          aria-label="Tiến độ mô phỏng đường bế"
          min="0"
          max={SEEK_STEPS}
          step="1"
          value={total ? Math.round(distance / total * SEEK_STEPS) : 0}
          disabled={!total}
          onChange={(event) => {
            setPlaying(false);
            setDistance(Number(event.target.value) / SEEK_STEPS * total);
          }}
          className="block w-full accent-emerald-700"
        />
      </div>
    </dialog>
  );
}
