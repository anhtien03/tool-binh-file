import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { TOOLPATH_PRESETS } from '../engine/stickerCutToolpath';

const TRAVEL_COLOR = '#64748b';
const SEEK_STEPS = 10000;

export default function StickerToolpathPreview({
  paths,
  stats = null,
  preset = 'banded',
  onPresetChange = null,
  widthMm,
  heightMm,
  onClose,
}) {
  const dialogRef = useRef(null);
  const pathRefs = useRef([]);
  const [timeline, setTimeline] = useState([]);
  const [distance, setDistance] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(2);
  const [showAllTravels, setShowAllTravels] = useState(true);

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
      if (!path) continue;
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

  const travelSteps = useMemo(() => timeline.filter((step) => step.travel), [timeline]);
  const presetList = Object.values(TOOLPATH_PRESETS);

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="sticker-toolpath-title"
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      className="m-auto w-[calc(100%_-_1rem)] max-w-[48rem] max-h-[94dvh] overflow-auto rounded-xl border border-slate-200 bg-white p-0 text-slate-900 shadow-2xl backdrop:bg-slate-950/55"
    >
      <header className="flex items-center justify-between gap-4 border-b border-slate-200 px-4 py-3">
        <div>
          <h2 id="sticker-toolpath-title" className="text-sm font-bold">Mô phỏng đường bế tối ưu (v2)</h2>
          <p className="mt-0.5 text-xs text-slate-600">Đồng bộ thứ tự cắt + điểm vào dao giữa mô phỏng và File Bế (.AI / SVG / DXF)</p>
        </div>
        <button type="button" onClick={onClose} className="rounded-md border border-slate-200 px-3 py-1.5 text-xs font-semibold hover:bg-slate-50 cursor-pointer">Đóng</button>
      </header>

      {/* Preset switcher + Before/After optimization telemetry */}
      <div className="border-b border-slate-200 bg-slate-50/90 px-4 py-2.5 flex flex-col gap-2">
        {typeof onPresetChange === 'function' && (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {presetList.map((p) => {
                const active = preset === p.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    title={p.description}
                    onClick={() => onPresetChange(p.id)}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-bold border transition-colors cursor-pointer ${
                      active
                        ? 'bg-[#087F5B] text-white border-[#087F5B]'
                        : 'bg-white text-slate-700 border-slate-200 hover:bg-emerald-50 hover:border-emerald-300'
                    }`}
                  >
                    {p.label}
                  </button>
                );
              })}
            </div>
            <label className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-slate-600 cursor-pointer">
              <input
                type="checkbox"
                checked={showAllTravels}
                onChange={(e) => setShowAllTravels(e.target.checked)}
                className="accent-[#087F5B]"
              />
              Hiện đường nhấc dao
            </label>
          </div>
        )}

        {stats && (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
            <div className="rounded-lg bg-white border border-slate-200 px-2.5 py-1.5">
              <div className="text-[10px] text-slate-500 font-semibold">Quãng nhấc dao</div>
              <div className="font-mono font-bold text-slate-900">
                {Math.round(stats.travelMm)} mm
                {stats.baselineTravelMm > stats.travelMm + 1 && (
                  <span className="ml-1 text-[10px] text-emerald-700 font-extrabold">
                    (-{Math.round(((stats.baselineTravelMm - stats.travelMm) / stats.baselineTravelMm) * 100)}%)
                  </span>
                )}
              </div>
              <div className="text-[9.5px] text-slate-400 font-mono">Gốc: {Math.round(stats.baselineTravelMm)} mm</div>
            </div>
            <div className="rounded-lg bg-white border border-slate-200 px-2.5 py-1.5">
              <div className="text-[10px] text-slate-500 font-semibold">Thời gian chạy không</div>
              <div className="font-mono font-bold text-slate-900">
                {stats.travelSeconds.toFixed(2)}s
                {stats.savedPercent >= 1 && (
                  <span className="ml-1 text-[10px] text-emerald-700 font-extrabold">
                    (-{Math.round(stats.savedPercent)}%)
                  </span>
                )}
              </div>
              <div className="text-[9.5px] text-slate-400 font-mono">Gốc: {stats.baselineTravelSeconds.toFixed(2)}s</div>
            </div>
            <div className="rounded-lg bg-white border border-slate-200 px-2.5 py-1.5">
              <div className="text-[10px] text-slate-500 font-semibold">Kéo giấy lùi (trục Y)</div>
              <div className="font-mono font-bold text-slate-900">{Math.round(stats.backFeedMm)} mm</div>
              <div className="text-[9.5px] text-slate-400 font-mono">Gốc: {Math.round(stats.baselineBackFeedMm)} mm</div>
            </div>
            <div className="rounded-lg bg-white border border-slate-200 px-2.5 py-1.5">
              <div className="text-[10px] text-slate-500 font-semibold">Số nét / Nhấc dao</div>
              <div className="font-mono font-bold text-slate-900">{subpaths.length} nét · {stats.lifts} lần</div>
              <div className="text-[9.5px] text-slate-400">{TOOLPATH_PRESETS[preset]?.id === 'banded' ? 'Băng Y 60 mm' : TOOLPATH_PRESETS[preset]?.id === 'fastest' ? '2-Opt + Or-Opt' : 'Chưa tối ưu'}</div>
            </div>
          </div>
        )}
      </div>

      <div className="flex justify-center bg-slate-100 p-4">
        <svg
          viewBox={`0 0 ${widthMm} ${heightMm}`}
          role="img"
          aria-label="Vị trí đầu dao trên tờ in"
          className="block h-[min(50dvh,28rem)] w-auto max-w-full"
        >
          <rect width={widthMm} height={heightMm} fill="white" stroke="#cbd5e1" vectorEffect="non-scaling-stroke" />
          <g fill="none" strokeWidth="1.25">
            {subpaths.map(({ d, color }, index) => (
              <path key={index} ref={(node) => { pathRefs.current[index] = node; }} d={d} stroke={color} opacity=".28" vectorEffect="non-scaling-stroke" />
            ))}
          </g>
          {showAllTravels && (
            <g fill="none" stroke={TRAVEL_COLOR} strokeWidth="0.9" strokeDasharray="3 4" opacity=".45">
              {travelSteps.map((step, i) => (
                <line
                  key={i}
                  x1={step.from.x}
                  y1={step.from.y}
                  x2={step.to.x}
                  y2={step.to.y}
                  vectorEffect="non-scaling-stroke"
                />
              ))}
            </g>
          )}
          <g fill="none" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            {timeline.map((step) => {
              if (step.travel || step.start >= distance) return null;
              const fraction = Math.min(1, (distance - step.start) / (step.end - step.start));
              const { d, color } = subpaths[step.index];
              return <path key={step.index} d={d} pathLength="1" strokeDasharray={fraction < 1 ? `${fraction} 1` : undefined} stroke={color} vectorEffect="non-scaling-stroke" />;
            })}
            {segment?.travel && (
              <line x1={segment.from.x} y1={segment.from.y} x2={segment.to.x} y2={segment.to.y} stroke="#0f172a" strokeWidth="1.5" strokeDasharray="4 4" vectorEffect="non-scaling-stroke" />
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
            className="min-w-24 rounded-md bg-emerald-700 px-3 py-2 font-semibold text-white hover:bg-emerald-800 disabled:opacity-40 cursor-pointer"
          >
            {playing ? 'Tạm dừng' : finished ? 'Chạy lại' : 'Chạy'}
          </button>
          <button type="button" onClick={() => { setPlaying(false); setDistance(0); }} className="rounded-md border border-slate-200 px-3 py-2 font-semibold hover:bg-slate-50 cursor-pointer">Về đầu</button>
          <select aria-label="Tốc độ mô phỏng" value={speed} onChange={(event) => setSpeed(Number(event.target.value))} className="rounded-md border border-slate-200 bg-white px-2 py-2">
            {[0.5, 1, 2, 4, 8].map((rate) => <option key={rate} value={rate}>{rate}×</option>)}
          </select>
          <output className="ml-auto font-semibold" style={{ color: finished ? '#334155' : activeColor }}>
            {!segment ? 'Không có đường bế' : finished ? 'Hoàn tất' : `${segment.travel ? 'Nhấc dao' : 'Đang bế'} · ${segment.index + 1}/${subpaths.length}`}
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
