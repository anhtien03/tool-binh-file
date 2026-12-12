import React from 'react';

const severityStyles = {
  error: { label: 'Cần sửa', text: 'text-rose-800', border: 'border-rose-200', fill: 'bg-rose-50' },
  warning: { label: 'Kiểm tra lại', text: 'text-amber-900', border: 'border-amber-200', fill: 'bg-amber-50' },
  info: { label: 'Lưu ý', text: 'text-sky-800', border: 'border-sky-200', fill: 'bg-sky-50' },
};

function distanceLabel(value) {
  return Number.isFinite(value?.mm) ? `${value.mm.toLocaleString('vi-VN', { maximumFractionDigits: 2 })} mm` : '—';
}

export default function StickerPreflightPanel({ report, pending, sheetIndex, onShowLocation, onFix }) {
  const issues = pending ? [] : report?.issues || [];
  const sheet = !pending && report?.sheets?.[sheetIndex];
  const errors = issues.filter(({ severity }) => severity === 'error').length;
  const reminders = issues.length - errors;
  const summary = pending ? 'Đang kiểm tra' : !report ? 'Chờ bài bình'
    : errors ? `${errors} lỗi · ${reminders} lưu ý` : reminders ? `${reminders} lưu ý` : 'Đạt kiểm tra';
  const summaryStyle = errors ? severityStyles.error : reminders ? severityStyles.info
    : { text: pending || !report ? 'text-slate-600' : 'text-emerald-800', fill: pending || !report ? 'bg-slate-100' : 'bg-emerald-50' };

  return (
    <details
      data-testid="sticker-preflight"
      open={issues.length > 0}
      className="rounded-lg border border-slate-200 bg-white text-xs"
    >
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-2.5 py-2 [&::-webkit-details-marker]:hidden">
        <span className="font-semibold text-slate-900">Kiểm tra trước khi xuất</span>
        <span className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold ${summaryStyle.fill} ${summaryStyle.text}`}>{summary}</span>
      </summary>
      <div className="max-h-[min(26vh,13rem)] space-y-2 overflow-auto border-t border-slate-100 p-2">
        {sheet && (
          <dl className="grid grid-cols-3 gap-1 text-center text-[10px] text-slate-600">
            {[
              ['Khe bế gần nhất', sheet.cutGap],
              ['Khe bleed', sheet.bleedGap],
              ['Cách vùng bon', sheet.markGap],
            ].map(([label, value]) => (
              <div key={label} className="rounded bg-slate-50 px-1 py-1.5">
                <dd className="font-semibold tabular-nums text-slate-900">{distanceLabel(value)}</dd>
                <dt>{label}</dt>
              </div>
            ))}
          </dl>
        )}
        {!issues.length && (
          <p className="px-1 text-slate-600">
            {pending ? 'Đang cập nhật theo bài bình mới.' : sheet ? `Tờ ${sheetIndex + 1} · ${sheet.count} tem`
              : report ? 'Đã kiểm tra trạng thái bài bình.' : 'Tạo bài bình để kiểm tra vị trí đường bế.'}
          </p>
        )}
        {issues.map((issue) => {
          const style = severityStyles[issue.severity] || severityStyles.warning;
          const [first, ...rest] = issue.locations;
          const active = issue.locations.find((location) => location.sheetIndex === sheetIndex) || first;
          return (
            <article key={issue.key} className={`rounded-lg border px-2 py-1.5 ${style.border} ${style.fill}`}>
              <div className="flex items-start justify-between gap-2">
                <div>
                  <span className={`text-[10px] font-semibold ${style.text}`}>{style.label}</span>
                  <h4 className="font-semibold leading-snug text-slate-900">{issue.title}</h4>
                </div>
                {active && (
                  <button type="button" onClick={() => onShowLocation(active, issue)}
                    className="shrink-0 rounded-md border border-slate-300 bg-white px-2 py-1 text-[10px] font-semibold text-slate-800 hover:border-emerald-600">
                    Xem vị trí
                  </button>
                )}
              </div>
              {issue.detail && <p className="mt-0.5 text-[11px] leading-snug text-slate-700">{issue.count ? `${issue.count} cặp. ` : ''}{issue.detail}</p>}
              {active && <p className="mt-0.5 text-[10px] text-slate-600">Tờ {active.sheetIndex + 1} · {active.label}</p>}
              {rest.length > 0 && (
                <details className="mt-1 text-[10px] text-slate-700">
                  <summary className="cursor-pointer">Vị trí đã ghi nhận ({issue.locations.length})</summary>
                  <div className="mt-1 flex flex-col gap-0.5">
                    {issue.locations.map((location, i) => (
                      <button type="button" key={i} onClick={() => onShowLocation(location, issue)}
                        className="rounded px-1 py-1 text-left font-medium hover:bg-white">
                        Tờ {location.sheetIndex + 1} · {location.label}
                      </button>
                    ))}
                  </div>
                </details>
              )}
              {issue.actions?.length > 0 && (
                <div className="mt-1 flex flex-wrap gap-1">
                  {issue.actions.map((action) => (
                    <button type="button" key={action.id} onClick={() => onFix(action)}
                      className="rounded border border-slate-200 bg-white px-1.5 py-1 text-[10px] font-semibold text-slate-700 hover:border-emerald-600">
                      {action.label}
                    </button>
                  ))}
                </div>
              )}
            </article>
          );
        })}
      </div>
    </details>
  );
}
