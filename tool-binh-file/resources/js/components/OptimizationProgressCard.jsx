import React from 'react';

export default function OptimizationProgressCard({
  visible = true,
  title = 'Đang tối ưu bố cục dàn trang...',
  subtitle = 'Hệ thống đang thử nhiều cách xếp để tiết kiệm giấy nhất – vui lòng chờ giây lát.',
  percent = 0,
  onCancel = null,
  cancelLabel = 'Hủy',
  floating = true,
  className = '',
}) {
  if (!visible) return null;

  const numericPct = Number.isFinite(Number(percent)) ? Number(percent) : 0;
  const clampedPct = Math.max(0, Math.min(100, numericPct));
  const displayPct = Math.round(clampedPct);
  const barWidth = Math.max(6, clampedPct);

  const wrapperClass = floating
    ? 'fixed bottom-5 right-5 z-40 w-[340px] max-w-[calc(100vw-2rem)] pointer-events-auto'
    : 'w-full';

  return (
    <div
      role="status"
      aria-live="polite"
      className={`${wrapperClass} rounded-xl bg-blue-50/95 border border-blue-200 shadow-lg backdrop-blur-xs px-4 py-3 text-slate-800 ${className}`.trim()}
    >
      <div className="flex items-start justify-between gap-2.5">
        <div className="flex items-center gap-2.5 min-w-0">
          <span
            aria-hidden="true"
            className="w-4 h-4 rounded-full border-2 border-blue-200 border-t-blue-600 animate-spin shrink-0"
          />
          <div className="text-xs font-bold text-blue-950 truncate">{title}</div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <span className="text-xs font-extrabold tabular-nums text-blue-700">
            {displayPct}%
          </span>
          {typeof onCancel === 'function' && (
            <button
              type="button"
              data-testid="cancel-optimization-btn"
              onClick={onCancel}
              className="px-2.5 py-0.5 rounded-md bg-white hover:bg-[#DDF5EC] border border-slate-300 hover:border-[#087F5B] text-[10.5px] font-bold text-slate-700 hover:text-[#087F5B] shadow-2xs transition-colors cursor-pointer"
            >
              {cancelLabel}
            </button>
          )}
        </div>
      </div>

      <div className="mt-2 w-full h-2 rounded-full bg-blue-100 overflow-hidden">
        <div
          className="h-full rounded-full pk-shimmer-bar transition-all duration-200 ease-out"
          style={{ width: `${barWidth}%` }}
        />
      </div>

      {subtitle && (
        <div className="mt-1.5 text-[11px] leading-snug text-blue-900/80">
          {subtitle}
        </div>
      )}
    </div>
  );
}
