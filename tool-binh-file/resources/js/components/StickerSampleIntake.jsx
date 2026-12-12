import React, { useEffect, useState } from 'react';
import { flattenContourToPointsMm } from '../engine/clipper2GeometryEngine.js';
import { buildCutPathSvgD } from '../engine/pairPreviewEngine.js';

export default function StickerSampleIntake({ pages, artworkBytes, pdf, onDownload, onChoose }) {
  const [artworkUrl, setArtworkUrl] = useState('');
  useEffect(() => {
    const url = URL.createObjectURL(new Blob([artworkBytes], { type: 'image/png' }));
    setArtworkUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [artworkBytes]);

  return (
    <section data-testid="sticker-sample-intake" className="h-full overflow-auto bg-slate-50 px-4 py-5 sm:px-7">
      <div className="mx-auto max-w-5xl space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-xl font-bold text-slate-900">Đã tách {pages.length} mẫu</h2>
            <p className="mt-1 text-sm text-slate-600">Chọn cách bình để tính số tem và số tờ in.</p>
          </div>
          <button type="button" onClick={onDownload}
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-800 hover:border-emerald-600">
            Tải PDF mẫu ({pdf.pageCount} trang)
          </button>
        </div>
        <div className="grid gap-2 sm:grid-cols-2">
          {[
            ['sequential', 'Ghép nhiều mẫu chung tờ', 'Dàn các mẫu lên cùng một tờ. Có thể nhân trọn bộ.'],
            ['stepAndRepeat', 'Mỗi tờ một mẫu', 'Dàn riêng từng mẫu theo số lượng đặt in.'],
          ].map(([id, label, detail]) => (
            <button key={id} type="button" onClick={() => onChoose(id)}
              className="rounded-xl border border-emerald-200 bg-white p-3 text-left hover:border-emerald-600 hover:bg-emerald-50">
              <span className="block text-sm font-bold text-emerald-900">{label}</span>
              <span className="mt-0.5 block text-xs text-slate-600">{detail}</span>
            </button>
          ))}
        </div>
        <ul aria-label="Danh sách mẫu đã tách" className="grid grid-cols-2 gap-2 sm:grid-cols-4 xl:grid-cols-6">
          {pages.map(({ pageNum, label, contoursMm, sourceSizeMm }) => {
            const contour = contoursMm?.[0];
            const points = flattenContourToPointsMm(contour, 0.04);
            const xs = points.map(([x]) => x);
            const ys = points.map(([, y]) => y);
            const x = Math.min(...xs), y = Math.min(...ys);
            const width = Math.max(...xs) - x, height = Math.max(...ys) - y;
            const outline = buildCutPathSvgD({ kind: 'bezier', beziersMm: contour?.beziersMm, closed: true });
            return (
              <li key={pageNum} className="rounded-lg border border-slate-200 bg-white p-2 text-xs text-slate-700">
                {width > 0 && height > 0 && artworkUrl && (
                  <svg aria-hidden="true" viewBox={`${x - 1} ${y - 1} ${width + 2} ${height + 2}`} className="mx-auto h-20 w-full">
                    <defs><clipPath id={`sample-trim-${pageNum}`}>
                      <path d={outline || `M ${points.map((p) => p.join(',')).join(' L ')} Z`} />
                    </clipPath></defs>
                    <image href={artworkUrl} width={sourceSizeMm.w} height={sourceSizeMm.h} clipPath={`url(#sample-trim-${pageNum})`} />
                  </svg>
                )}
                <div className="mt-1 font-semibold">{label ? label.replace(/^Tem\s*#/i, 'Mẫu #') : `Mẫu #${pageNum}`}</div>
                {width > 0 && height > 0 && (
                  <div className="text-[10px] text-slate-500">
                    {width.toLocaleString('vi-VN', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} × {height.toLocaleString('vi-VN', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} mm
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}
