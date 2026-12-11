import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { PkIcon } from './PrintKitUI';

/**
 * Reusable viewport-clamped hover tooltip badge ("?").
 * Renders into document.body via React Portal so overflow-y-auto sidebars never clip it.
 */
export function HoverHelpBadge({
  children,
  ariaLabel = 'Giải thích chức năng',
  widthPx = 256,
  className = '',
  stopPropagation = false,
}) {
  const triggerRef = useRef(null);
  const [pos, setPos] = useState(null);

  const openTooltip = () => {
    const el = triggerRef.current;
    if (!el || typeof window === 'undefined') return;
    const rect = el.getBoundingClientRect();
    const margin = 10;
    const effW = Math.min(widthPx, Math.max(180, window.innerWidth - margin * 2));
    let left = rect.left + rect.width / 2 - effW / 2;
    if (left + effW > window.innerWidth - margin) left = window.innerWidth - margin - effW;
    if (left < margin) left = margin;
    const spaceBelow = window.innerHeight - rect.bottom;
    const placeAbove = spaceBelow < 180 && rect.top > spaceBelow;
    setPos({
      left,
      top: placeAbove ? rect.top - 8 : rect.bottom + 8,
      placeAbove,
      width: effW,
    });
  };

  const closeTooltip = () => setPos(null);

  return (
    <>
      <span
        ref={triggerRef}
        tabIndex={0}
        onMouseEnter={openTooltip}
        onMouseLeave={closeTooltip}
        onFocus={openTooltip}
        onBlur={closeTooltip}
        onClick={(e) => {
          if (stopPropagation) e.stopPropagation();
          if (pos) closeTooltip();
          else openTooltip();
        }}
        aria-label={ariaLabel}
        className={
          className ||
          'inline-flex items-center justify-center shrink-0 w-4 h-4 rounded-full bg-slate-100 hover:bg-emerald-100 border border-slate-300 text-[10px] font-extrabold text-slate-600 hover:text-emerald-800 cursor-help focus:outline-none focus-visible:ring-2 focus-visible:ring-[#087F5B]'
        }
      >
        ?
      </span>
      {pos && typeof document !== 'undefined'
        ? createPortal(
            <div
              role="tooltip"
              style={{
                position: 'fixed',
                left: `${Math.round(pos.left)}px`,
                top: `${Math.round(pos.top)}px`,
                width: `${Math.round(pos.width)}px`,
                transform: pos.placeAbove ? 'translateY(-100%)' : 'none',
                zIndex: 9999,
              }}
              className="pointer-events-none rounded-lg bg-slate-900/95 text-white text-[11px] font-normal leading-relaxed px-3 py-2.5 shadow-xl border border-slate-700/80 whitespace-normal"
            >
              {children}
            </div>,
            document.body
          )
        : null}
    </>
  );
}

const ACTIVE_CARD_CLS =
  'border-[#087F5B] bg-[#E6F4EF] text-[#087F5B] shadow-[0_0_0_1px_rgba(8,127,91,0.18)]';
const IDLE_CARD_CLS =
  'border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:bg-slate-50 hover:text-slate-800';

/**
 * Normalize Vietnamese text for accent-insensitive search filtering.
 */
function normalizeSearchText(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .trim();
}

/**
 * 1. FlowPatternPicker
 * 3 visual SVG icon buttons for 'Z' (Chữ Z), 'S' (Chữ S), 'N' (Chữ N) with clear 1→2→3→4 path arrows.
 */
export function FlowPatternPicker({ value = 'Z', onChange }) {
  const options = [
    {
      id: 'Z',
      label: 'Chữ Z',
      hint: '1→2→3→4',
      svg: (
        <svg viewBox="0 0 56 38" className="w-12 h-8" fill="none">
          <rect x="3" y="3" width="21" height="14" rx="2" stroke="currentColor" strokeWidth="1.2" opacity="0.35" />
          <rect x="32" y="3" width="21" height="14" rx="2" stroke="currentColor" strokeWidth="1.2" opacity="0.35" />
          <rect x="3" y="21" width="21" height="14" rx="2" stroke="currentColor" strokeWidth="1.2" opacity="0.35" />
          <rect x="32" y="21" width="21" height="14" rx="2" stroke="currentColor" strokeWidth="1.2" opacity="0.35" />
          <path
            d="M13 10 H42 L14 28 H43"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path d="M40 25.5 L44 28 L40 30.5" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
          <text x="7" y="13" fontSize="7" fontWeight="700" fill="currentColor">1</text>
          <text x="45" y="13" fontSize="7" fontWeight="700" fill="currentColor">2</text>
          <text x="7" y="31" fontSize="7" fontWeight="700" fill="currentColor">3</text>
          <text x="45" y="31" fontSize="7" fontWeight="700" fill="currentColor">4</text>
        </svg>
      ),
    },
    {
      id: 'S',
      label: 'Chữ S',
      hint: '1→2↓3→4',
      svg: (
        <svg viewBox="0 0 56 38" className="w-12 h-8" fill="none">
          <rect x="3" y="3" width="21" height="14" rx="2" stroke="currentColor" strokeWidth="1.2" opacity="0.35" />
          <rect x="32" y="3" width="21" height="14" rx="2" stroke="currentColor" strokeWidth="1.2" opacity="0.35" />
          <rect x="3" y="21" width="21" height="14" rx="2" stroke="currentColor" strokeWidth="1.2" opacity="0.35" />
          <rect x="32" y="21" width="21" height="14" rx="2" stroke="currentColor" strokeWidth="1.2" opacity="0.35" />
          <path
            d="M13 10 H42 V28 H14"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path d="M17 25.5 L13 28 L17 30.5" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
          <text x="7" y="13" fontSize="7" fontWeight="700" fill="currentColor">1</text>
          <text x="45" y="13" fontSize="7" fontWeight="700" fill="currentColor">2</text>
          <text x="45" y="31" fontSize="7" fontWeight="700" fill="currentColor">3</text>
          <text x="7" y="31" fontSize="7" fontWeight="700" fill="currentColor">4</text>
        </svg>
      ),
    },
    {
      id: 'N',
      label: 'Chữ N',
      hint: '1↓2↗3↓4',
      svg: (
        <svg viewBox="0 0 56 38" className="w-12 h-8" fill="none">
          <rect x="3" y="3" width="21" height="14" rx="2" stroke="currentColor" strokeWidth="1.2" opacity="0.35" />
          <rect x="32" y="3" width="21" height="14" rx="2" stroke="currentColor" strokeWidth="1.2" opacity="0.35" />
          <rect x="3" y="21" width="21" height="14" rx="2" stroke="currentColor" strokeWidth="1.2" opacity="0.35" />
          <rect x="32" y="21" width="21" height="14" rx="2" stroke="currentColor" strokeWidth="1.2" opacity="0.35" />
          <path
            d="M14 9 V28 L42 10 V28"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path d="M39.5 25 L42 29 L44.5 25" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
          <text x="7" y="13" fontSize="7" fontWeight="700" fill="currentColor">1</text>
          <text x="7" y="31" fontSize="7" fontWeight="700" fill="currentColor">2</text>
          <text x="45" y="13" fontSize="7" fontWeight="700" fill="currentColor">3</text>
          <text x="45" y="31" fontSize="7" fontWeight="700" fill="currentColor">4</text>
        </svg>
      ),
    },
  ];

  return (
    <div className="grid grid-cols-3 gap-1.5" role="radiogroup" aria-label="Kiểu chạy trang">
      {options.map((opt) => {
        const active = value === opt.id;
        return (
          <button
            key={opt.id}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => onChange && onChange(opt.id)}
            title={`${opt.label} (${opt.hint})`}
            className={`flex flex-col items-center justify-center gap-0.5 px-1.5 py-1.5 rounded-lg border transition-all cursor-pointer ${
              active ? ACTIVE_CARD_CLS : IDLE_CARD_CLS
            }`}
          >
            {opt.svg}
            <span className="text-[11px] font-bold leading-tight">{opt.label}</span>
          </button>
        );
      })}
    </div>
  );
}

/**
 * 2. BookBindingPicker
 * Visual SVG icon buttons for 'left' (2→3 Mở trái), 'right' (3←2 Mở phải), and (when allowTop) 'top' (2↓3 Gáy trên / Lịch).
 */
export function BookBindingPicker({ value = 'left', onChange, allowTop = true }) {
  const options = [
    {
      id: 'left',
      label: 'Mở trái',
      code: '2→3',
      svg: (
        <svg viewBox="0 0 56 36" className="w-12 h-7" fill="none">
          <rect x="4" y="5" width="23" height="26" rx="1.5" stroke="currentColor" strokeWidth="1.5" />
          <rect x="29" y="5" width="23" height="26" rx="1.5" stroke="currentColor" strokeWidth="1.5" />
          <line x1="28" y1="4" x2="28" y2="32" stroke="currentColor" strokeWidth="2.4" />
          <path d="M18 18 H37 M34 15 L37.5 18 L34 21" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          <text x="9" y="14" fontSize="7.5" fontWeight="700" fill="currentColor">2</text>
          <text x="42" y="14" fontSize="7.5" fontWeight="700" fill="currentColor">3</text>
        </svg>
      ),
    },
    {
      id: 'right',
      label: 'Mở phải',
      code: '3←2',
      svg: (
        <svg viewBox="0 0 56 36" className="w-12 h-7" fill="none">
          <rect x="4" y="5" width="23" height="26" rx="1.5" stroke="currentColor" strokeWidth="1.5" />
          <rect x="29" y="5" width="23" height="26" rx="1.5" stroke="currentColor" strokeWidth="1.5" />
          <line x1="28" y1="4" x2="28" y2="32" stroke="currentColor" strokeWidth="2.4" />
          <path d="M38 18 H19 M22 15 L18.5 18 L22 21" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          <text x="9" y="14" fontSize="7.5" fontWeight="700" fill="currentColor">3</text>
          <text x="42" y="14" fontSize="7.5" fontWeight="700" fill="currentColor">2</text>
        </svg>
      ),
    },
  ];

  if (allowTop) {
    options.push({
      id: 'top',
      label: 'Gáy trên / Lịch',
      code: '2↓3',
      svg: (
        <svg viewBox="0 0 56 36" className="w-12 h-7" fill="none">
          <rect x="12" y="3" width="32" height="14" rx="1.5" stroke="currentColor" strokeWidth="1.5" />
          <rect x="12" y="19" width="32" height="14" rx="1.5" stroke="currentColor" strokeWidth="1.5" />
          <line x1="11" y1="18" x2="45" y2="18" stroke="currentColor" strokeWidth="2.4" />
          <path d="M28 9 V27 M25.5 24 L28 27.5 L30.5 24" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          <text x="16" y="13" fontSize="7.5" fontWeight="700" fill="currentColor">2</text>
          <text x="16" y="29" fontSize="7.5" fontWeight="700" fill="currentColor">3</text>
        </svg>
      ),
    });
  }

  return (
    <div
      className={`grid gap-1.5 ${allowTop ? 'grid-cols-3' : 'grid-cols-2'}`}
      role="radiogroup"
      aria-label="Chiều đóng gáy sách"
    >
      {options.map((opt) => {
        const active = value === opt.id;
        return (
          <button
            key={opt.id}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => onChange && onChange(opt.id)}
            title={`${opt.code} ${opt.label}`}
            className={`flex flex-col items-center justify-center gap-0.5 px-1.5 py-1.5 rounded-lg border transition-all cursor-pointer ${
              active ? ACTIVE_CARD_CLS : IDLE_CARD_CLS
            }`}
          >
            {opt.svg}
            <span className="text-[10px] font-bold leading-tight text-center">{opt.label}</span>
            <span className="text-[9px] font-mono opacity-75 leading-none">{opt.code}</span>
          </button>
        );
      })}
    </div>
  );
}

const ALIGNMENT_CELLS = [
  { id: 'top-left', aliases: ['topLeft', 'top-left', 'topleft'], label: 'Góc trên trái' },
  { id: 'top', aliases: ['top', 'topCenter', 'top-center', 'topcenter'], label: 'Đỉnh trên (Nhíp trên)' },
  { id: 'top-right', aliases: ['topRight', 'top-right', 'topright'], label: 'Góc trên phải' },
  { id: 'left', aliases: ['left', 'centerLeft', 'center-left', 'middleLeft'], label: 'Canh trái' },
  { id: 'center', aliases: ['center', 'middle', 'centerCenter'], label: 'Canh giữa trung tâm' },
  { id: 'right', aliases: ['right', 'centerRight', 'center-right', 'middleRight'], label: 'Canh phải' },
  { id: 'bottom-left', aliases: ['bottomLeft', 'bottom-left', 'bottomleft'], label: 'Góc dưới trái' },
  { id: 'bottom', aliases: ['bottom', 'bottomCenter', 'bottom-center', 'bottomcenter'], label: 'Đáy dưới (Nhíp dưới)' },
  { id: 'bottom-right', aliases: ['bottomRight', 'bottom-right', 'bottomright'], label: 'Góc dưới phải' },
];

function resolveAlignmentId(value) {
  const raw = String(value || 'center').trim();
  const lower = raw.toLowerCase();
  const match = ALIGNMENT_CELLS.find(
    (c) => c.id === raw || c.aliases.some((a) => a.toLowerCase() === lower)
  );
  return match ? match.id : 'center';
}

/**
 * 3. AlignmentGridPicker
 * Compact 3x3 visual alignment anchor picker compatible with engine values ('center', 'top', 'bottom', 'top-left', etc.)
 * and camelCase aliases ('topLeft', 'topCenter', 'bottomLeft', etc.).
 */
export function AlignmentGridPicker({ value = 'center', onChange }) {
  const activeId = resolveAlignmentId(value);
  const activeCell = ALIGNMENT_CELLS.find((c) => c.id === activeId) || ALIGNMENT_CELLS[4];

  return (
    <div className="flex items-center gap-2.5">
      <div
        className="grid grid-cols-3 gap-1 p-1.5 rounded-lg border border-slate-200 bg-slate-50 shrink-0"
        role="radiogroup"
        aria-label="Vị trí căn lề bài in"
      >
        {ALIGNMENT_CELLS.map((cell) => {
          const active = cell.id === activeId;
          return (
            <button
              key={cell.id}
              type="button"
              role="radio"
              aria-checked={active}
              aria-label={cell.label}
              title={cell.label}
              onClick={() => onChange && onChange(cell.id)}
              className={`w-5 h-5 rounded flex items-center justify-center border transition-all cursor-pointer ${
                active
                  ? 'bg-[#087F5B] border-[#087F5B] shadow-xs'
                  : 'bg-white border-slate-200 hover:border-[#087F5B]/50 hover:bg-[#E6F4EF]/50'
              }`}
            >
              <span
                className={`block rounded-xs transition-transform ${
                  active ? 'w-2 h-2 bg-white scale-110' : 'w-1.5 h-1.5 bg-slate-400'
                }`}
              />
            </button>
          );
        })}
      </div>
      <div className="min-w-0 flex flex-col">
        <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
          Điểm neo
        </span>
        <span className="text-xs font-bold text-slate-800 truncate">{activeCell.label}</span>
      </div>
    </div>
  );
}

/**
 * 4. MarkShapePicker
 * Visual SVG icon buttons for 'circle5mm', 'circleHollow', 'square', 'graphtec', 'graphtecType2', 'none'.
 */
export function MarkShapePicker({ value = 'circle5mm', onChange }) {
  const options = [
    {
      id: 'circle5mm',
      label: '● Tròn',
      title: 'Boong tròn đặc (5mm)',
      svg: (
        <svg viewBox="0 0 28 28" className="w-6 h-6" fill="none">
          <circle cx="14" cy="14" r="6.5" fill="currentColor" />
        </svg>
      ),
    },
    {
      id: 'circleHollow',
      label: '○ Rỗng',
      title: 'Boong tròn rỗng',
      svg: (
        <svg viewBox="0 0 28 28" className="w-6 h-6" fill="none">
          <circle cx="14" cy="14" r="6.5" stroke="currentColor" strokeWidth="2.2" />
        </svg>
      ),
    },
    {
      id: 'square',
      label: '■ Vuông',
      title: 'Boong vuông đặc',
      svg: (
        <svg viewBox="0 0 28 28" className="w-6 h-6" fill="none">
          <rect x="7.5" y="7.5" width="13" height="13" rx="1" fill="currentColor" />
        </svg>
      ),
    },
    {
      id: 'graphtec',
      label: '┌┐ L ôm trong',
      title: 'Boong góc L ôm vào trong (Graphtec Type 1)',
      svg: (
        <svg viewBox="0 0 28 28" className="w-6 h-6" fill="none">
          <path d="M5 11 V5 H11" stroke="currentColor" strokeWidth="2" strokeLinecap="square" />
          <path d="M17 5 H23 V11" stroke="currentColor" strokeWidth="2" strokeLinecap="square" />
          <path d="M5 17 V23 H11" stroke="currentColor" strokeWidth="2" strokeLinecap="square" />
          <path d="M17 23 H23 V17" stroke="currentColor" strokeWidth="2" strokeLinecap="square" />
        </svg>
      ),
    },
    {
      id: 'graphtecType2',
      label: '┘└ L ngược',
      title: 'Boong góc L ngược (Graphtec Type 2)',
      svg: (
        <svg viewBox="0 0 28 28" className="w-6 h-6" fill="none">
          <path d="M11 5 V11 H5" stroke="currentColor" strokeWidth="2" strokeLinecap="square" />
          <path d="M17 5 V11 H23" stroke="currentColor" strokeWidth="2" strokeLinecap="square" />
          <path d="M5 17 H11 V23" stroke="currentColor" strokeWidth="2" strokeLinecap="square" />
          <path d="M23 17 H17 V23" stroke="currentColor" strokeWidth="2" strokeLinecap="square" />
        </svg>
      ),
    },
    {
      id: 'none',
      label: 'Không',
      title: 'Không in boong định vị',
      svg: (
        <svg viewBox="0 0 28 28" className="w-6 h-6" fill="none">
          <circle cx="14" cy="14" r="7.5" stroke="currentColor" strokeWidth="1.6" opacity="0.45" />
          <line x1="8.5" y1="19.5" x2="19.5" y2="8.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
        </svg>
      ),
    },
  ];

  return (
    <div className="grid grid-cols-3 gap-1.5" role="radiogroup" aria-label="Hình dạng boong định vị">
      {options.map((opt) => {
        const active = value === opt.id;
        return (
          <button
            key={opt.id}
            type="button"
            role="radio"
            aria-checked={active}
            title={opt.title}
            onClick={() => onChange && onChange(opt.id)}
            className={`flex flex-col items-center justify-center gap-0.5 px-1.5 py-1.5 rounded-lg border transition-all cursor-pointer ${
              active ? ACTIVE_CARD_CLS : IDLE_CARD_CLS
            }`}
          >
            {opt.svg}
            <span className="text-[10px] font-bold leading-tight text-center">{opt.label}</span>
          </button>
        );
      })}
    </div>
  );
}

/**
 * 5. SafeZoneCornerPicker
 * 3 visual SVG icon buttons for 'chamfer_45' (Vát 45°), 'notch_90' (Khoét 90°), 'rect' (Chữ nhật).
 */
export function SafeZoneCornerPicker({ value = 'chamfer_45', onChange }) {
  const options = [
    {
      id: 'chamfer_45',
      label: 'Vát 45°',
      title: 'Vùng an toàn vát chéo 45° né boong góc',
      svg: (
        <svg viewBox="0 0 44 32" className="w-10 h-7" fill="none">
          <rect x="2" y="2" width="40" height="28" rx="2" stroke="currentColor" strokeWidth="1.1" opacity="0.3" />
          <circle cx="7" cy="7" r="2.2" fill="currentColor" />
          <circle cx="37" cy="7" r="2.2" fill="currentColor" />
          <circle cx="7" cy="25" r="2.2" fill="currentColor" />
          <circle cx="37" cy="25" r="2.2" fill="currentColor" />
          <polygon
            points="13,5 31,5 39,12 39,20 31,27 13,27 5,20 5,12"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeDasharray="2.5 1.5"
            fill="currentColor"
            fillOpacity="0.1"
          />
        </svg>
      ),
    },
    {
      id: 'notch_90',
      label: 'Khoét 90°',
      title: 'Vùng an toàn khoét góc vuông 90° né boong',
      svg: (
        <svg viewBox="0 0 44 32" className="w-10 h-7" fill="none">
          <rect x="2" y="2" width="40" height="28" rx="2" stroke="currentColor" strokeWidth="1.1" opacity="0.3" />
          <circle cx="7" cy="7" r="2.2" fill="currentColor" />
          <circle cx="37" cy="7" r="2.2" fill="currentColor" />
          <circle cx="7" cy="25" r="2.2" fill="currentColor" />
          <circle cx="37" cy="25" r="2.2" fill="currentColor" />
          <polygon
            points="12,5 32,5 32,11 39,11 39,21 32,21 32,27 12,27 12,21 5,21 5,11 12,11"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeDasharray="2.5 1.5"
            fill="currentColor"
            fillOpacity="0.1"
          />
        </svg>
      ),
    },
    {
      id: 'rect',
      label: 'Chữ nhật',
      title: 'Vùng an toàn hình chữ nhật co đều 4 cạnh',
      svg: (
        <svg viewBox="0 0 44 32" className="w-10 h-7" fill="none">
          <rect x="2" y="2" width="40" height="28" rx="2" stroke="currentColor" strokeWidth="1.1" opacity="0.3" />
          <circle cx="7" cy="7" r="2.2" fill="currentColor" />
          <circle cx="37" cy="7" r="2.2" fill="currentColor" />
          <circle cx="7" cy="25" r="2.2" fill="currentColor" />
          <circle cx="37" cy="25" r="2.2" fill="currentColor" />
          <rect
            x="11"
            y="8"
            width="22"
            height="16"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeDasharray="2.5 1.5"
            fill="currentColor"
            fillOpacity="0.1"
          />
        </svg>
      ),
    },
  ];

  return (
    <div className="grid grid-cols-3 gap-1.5" role="radiogroup" aria-label="Kiểu góc vùng an toàn">
      {options.map((opt) => {
        const active = value === opt.id;
        return (
          <button
            key={opt.id}
            type="button"
            role="radio"
            aria-checked={active}
            title={opt.title}
            onClick={() => onChange && onChange(opt.id)}
            className={`flex flex-col items-center justify-center gap-0.5 px-1.5 py-1.5 rounded-lg border transition-all cursor-pointer ${
              active ? ACTIVE_CARD_CLS : IDLE_CARD_CLS
            }`}
          >
            {opt.svg}
            <span className="text-[10px] font-bold leading-tight text-center">{opt.label}</span>
          </button>
        );
      })}
    </div>
  );
}

const DEFAULT_STUDIO_GROUPS = [
  {
    id: 'imposition',
    title: 'Bình Bài In',
    items: [
      { id: 'namecard', label: 'Bình Cắt Xén / Namecard', desc: 'Dàn lưới thẻ, tờ rơi, phiếu giảm giá', icon: 'grid' },
      { id: 'sticker', label: 'Bình Tem Bế Tự Động', desc: 'Xếp tem nhãn & đường cắt máy bế', icon: 'sticker' },
      { id: 'booklet', label: 'Bình Sách & Catalog', desc: 'Đóng kim giữa, keo gáy, tờ gấp 3D', icon: 'book' },
      { id: 'viewer', label: 'Xem nhanh File PDF', desc: 'Kiểm tra trang nguồn trước khi bình', icon: 'eye' },
    ],
  },
  {
    id: 'prepress',
    title: 'Chế bản & Đường cắt',
    items: [
      { id: 'bleed', label: 'Bóc Tách Đường Bế & Tràn Nền', desc: 'Tạo CutContour và tràn nền tự động', icon: 'blade' },
      { id: 'dieline', label: 'Thiết Kế Khuôn Hộp 3D', desc: 'Tạo khuôn bế bao bì & xem gấp 3D', icon: 'box' },
    ],
  },
  {
    id: 'pdf_prep',
    title: 'Chuẩn hóa File PDF',
    items: [
      { id: 'organizer', label: 'Tổ Chức & Gộp Trang', desc: 'Xoay, sắp xếp, xóa hoặc tách trang', icon: 'shuffle' },
      { id: 'resize', label: 'Đổi Khổ Giấy PDF', desc: 'Co giãn hoặc đưa về khổ chuẩn in', icon: 'resize' },
      { id: 'crop', label: 'Cắt Xén Lề (Crop)', desc: 'Cắt gọn phần thừa quanh bài in', icon: 'crop' },
      { id: 'trimShift', label: 'Dịch Chuyển Bù Lề', desc: 'Căn chỉnh lệch 2 mặt trước/sau', icon: 'shift' },
      { id: 'overlay', label: 'Chồng Lớp / Đóng Dấu', desc: 'Ghép watermark, phôi hoặc khuôn đè', icon: 'layers' },
    ],
  },
  {
    id: 'packaging_data',
    title: 'Bao bì & Dữ liệu',
    items: [
      { id: 'numbering', label: 'Đánh Số Nhảy Tự Động', desc: 'Đánh số hóa đơn, vé, tem bảo hành', icon: 'hash' },
      { id: 'vdp', label: 'Trộn Dữ Liệu Biến Đổi (VDP)', desc: 'In hàng loạt tên, mã QR từ Excel/CSV', icon: 'database' },
    ],
  },
  {
    id: 'workshop_utils',
    title: 'Tiện ích xưởng',
    items: [
      { id: 'preflight', label: 'Kiểm Tra File Trước In', desc: 'Soi hệ màu, độ phân giải và khổ trang', icon: 'preflight' },
      { id: 'quote', label: 'Tính Giá & Định Mức Giấy', desc: 'Ước tính số tờ in và chi phí nhanh', icon: 'calculator' },
      { id: 'library', label: 'Thư Viện Mẫu Xưởng', desc: 'Mẫu bài in và khuôn bế hay dùng', icon: 'folder' },
    ],
  },
];

/**
 * 6. StudioSwitcherMenu
 * Top-Bar dropdown switcher with Ctrl+K hint, instant search, 5 organized groups, Escape & click-outside close.
 */
export function StudioSwitcherMenu({
  activeStudio,
  activeLabel,
  groups = [],
  onSelectStudio,
  openExternal = false,
  onOpenChange,
}) {
  const [internalOpen, setInternalOpen] = useState(false);
  const [query, setQuery] = useState('');
  const containerRef = useRef(null);
  const searchInputRef = useRef(null);

  const isOpen = openExternal || internalOpen;

  const setOpenState = (next) => {
    setInternalOpen(next);
    if (onOpenChange) onOpenChange(next);
    if (!next) setQuery('');
  };

  useEffect(() => {
    if (openExternal) {
      setInternalOpen(true);
    }
  }, [openExternal]);

  useEffect(() => {
    if (isOpen && searchInputRef.current) {
      searchInputRef.current.focus();
    }
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return undefined;

    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setOpenState(false);
      }
    };

    const handleMouseDown = (e) => {
      if (containerRef.current && !containerRef.current.contains(e.target)) {
        setOpenState(false);
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    document.addEventListener('mousedown', handleMouseDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('mousedown', handleMouseDown);
    };
  }, [isOpen]);

  const effectiveGroups = useMemo(() => {
    return Array.isArray(groups) && groups.length > 0 ? groups : DEFAULT_STUDIO_GROUPS;
  }, [groups]);

  const filteredGroups = useMemo(() => {
    const q = normalizeSearchText(query);
    if (!q) return effectiveGroups;
    return effectiveGroups
      .map((g) => {
        const groupTitle = g.title || g.label || '';
        const groupMatches = normalizeSearchText(groupTitle).includes(q);
        const items = (g.items || []).filter((item) => {
          if (groupMatches) return true;
          const haystack = normalizeSearchText(
            `${item.label || ''} ${item.desc || item.description || ''} ${item.id || ''}`
          );
          return haystack.includes(q);
        });
        return { ...g, items };
      })
      .filter((g) => (g.items || []).length > 0);
  }, [effectiveGroups, query]);

  const resolvedActiveLabel = useMemo(() => {
    if (activeLabel) return activeLabel;
    for (const g of effectiveGroups) {
      const found = (g.items || []).find((i) => i.id === activeStudio);
      if (found) return found.label;
    }
    return 'Chọn công cụ';
  }, [activeLabel, activeStudio, effectiveGroups]);

  const handleSelect = (studioId) => {
    if (onSelectStudio) onSelectStudio(studioId);
    setOpenState(false);
  };

  return (
    <div ref={containerRef} className="relative inline-block">
      <button
        type="button"
        onClick={() => setOpenState(!isOpen)}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        className="flex items-center gap-2 h-8 px-2.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 hover:border-slate-300 text-slate-800 transition-colors cursor-pointer shadow-2xs"
      >
        <PkIcon name="grid" className="w-3.5 h-3.5 text-[#087F5B] shrink-0" />
        <span className="text-xs font-bold max-w-[200px] truncate">{resolvedActiveLabel}</span>
        <span className="text-[10px] text-slate-400 leading-none">▾</span>
        <kbd className="hidden sm:inline-flex items-center px-1.5 py-0.5 text-[10px] font-mono font-semibold text-slate-500 bg-slate-100 border border-slate-200 rounded">
          Ctrl+K
        </kbd>
      </button>

      {isOpen && (
        <div
          role="menu"
          className="absolute left-0 top-full mt-1.5 w-[360px] max-w-[92vw] rounded-xl border border-slate-200 bg-white shadow-xl z-50 overflow-hidden"
        >
          <div className="p-2 border-b border-slate-100 bg-slate-50/70">
            <div className="relative flex items-center">
              <PkIcon
                name="search"
                className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 pointer-events-none"
              />
              <input
                ref={searchInputRef}
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Tìm công cụ..."
                aria-label="Tìm công cụ"
                className="w-full pl-8 pr-7 py-1.5 text-xs bg-white border border-slate-200 rounded-lg text-slate-800 placeholder:text-slate-400 focus:outline-none focus:border-[#087F5B] focus:ring-2 focus:ring-[#087F5B]/15"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => setQuery('')}
                  aria-label="Xóa từ khóa"
                  className="absolute right-2 text-slate-400 hover:text-slate-600 cursor-pointer"
                >
                  <PkIcon name="close" className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>

          <div className="max-h-[420px] overflow-y-auto p-1.5 space-y-2">
            {filteredGroups.length === 0 ? (
              <div className="py-6 text-center text-xs text-slate-400">
                Không tìm thấy công cụ phù hợp
              </div>
            ) : (
              filteredGroups.map((group) => (
                <div key={group.id || group.title || group.label}>
                  <div className="px-2 py-1 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                    {group.title || group.label}
                  </div>
                  <div className="space-y-0.5">
                    {(group.items || []).map((item) => {
                      const isActive = item.id === activeStudio;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          role="menuitem"
                          onClick={() => handleSelect(item.id)}
                          className={`w-full flex items-start gap-2.5 px-2.5 py-2 rounded-lg text-left transition-colors cursor-pointer ${
                            isActive
                              ? 'bg-[#E6F4EF] text-[#087F5B]'
                              : 'text-slate-700 hover:bg-slate-100/80'
                          }`}
                        >
                          <span
                            className={`mt-0.5 p-1 rounded-md shrink-0 ${
                              isActive
                                ? 'bg-[#087F5B] text-white'
                                : 'bg-slate-100 text-slate-500'
                            }`}
                          >
                            <PkIcon name={item.icon || 'file'} className="w-3.5 h-3.5" />
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="block text-xs font-bold leading-snug truncate">
                              {item.label}
                            </span>
                            {(item.desc || item.description) && (
                              <span
                                className={`block text-[11px] leading-snug truncate ${
                                  isActive ? 'text-[#087F5B]/80' : 'text-slate-500'
                                }`}
                              >
                                {item.desc || item.description}
                              </span>
                            )}
                          </span>
                          {isActive && (
                            <span className="mt-1 w-2 h-2 rounded-full bg-[#087F5B] shrink-0" />
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * 7. ExportSplitButton
 * Primary #087F5B action button + attached ▾ dropdown toggle for secondary export actions.
 */
export function ExportSplitButton({
  primaryLabel = 'Xuất File IN',
  onPrimaryClick,
  primaryDisabled = false,
  loading = false,
  menuItems = [],
  dropUp = false,
  fullWidth = false,
}) {
  const [open, setOpen] = useState(false);
  const [resolvedDropUp, setResolvedDropUp] = useState(Boolean(dropUp));
  const containerRef = useRef(null);

  useEffect(() => {
    if (!open) return undefined;

    if (dropUp) {
      setResolvedDropUp(true);
    } else if (containerRef.current && typeof window !== 'undefined') {
      const rect = containerRef.current.getBoundingClientRect();
      const spaceBelow = window.innerHeight - rect.bottom;
      setResolvedDropUp(spaceBelow < 320 && rect.top > spaceBelow);
    }

    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setOpen(false);
      }
    };

    const handleMouseDown = (e) => {
      if (containerRef.current && !containerRef.current.contains(e.target)) {
        setOpen(false);
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    document.addEventListener('mousedown', handleMouseDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('mousedown', handleMouseDown);
    };
  }, [open, dropUp]);

  const hasMenu = Array.isArray(menuItems) && menuItems.length > 0;
  const isBtnDisabled = primaryDisabled || loading;
  const allMenuDisabled =
    hasMenu && menuItems.filter((it) => it && it.label).every((it) => Boolean(it.disabled));
  const isChevronDisabled = loading || allMenuDisabled;

  return (
    <div ref={containerRef} className={`relative inline-flex items-stretch ${fullWidth ? 'w-full' : ''}`}>
      <button
        type="button"
        disabled={isBtnDisabled}
        onClick={() => !isBtnDisabled && onPrimaryClick && onPrimaryClick()}
        className={`inline-flex items-center justify-center gap-1.5 h-8 px-3 text-xs font-bold text-white transition-colors ${
          fullWidth ? 'flex-1 min-w-0' : ''
        } ${
          hasMenu ? 'rounded-l-lg' : 'rounded-lg'
        } ${
          isBtnDisabled
            ? 'bg-[#087F5B]/55 cursor-not-allowed'
            : 'bg-[#087F5B] hover:bg-[#076C4D] active:bg-[#065A40] cursor-pointer shadow-xs'
        }`}
      >
        {loading ? (
          <svg className="w-3.5 h-3.5 animate-spin shrink-0" viewBox="0 0 24 24" fill="none">
            <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="2.5" opacity="0.3" />
            <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />
          </svg>
        ) : (
          <PkIcon name="download" className="w-3.5 h-3.5 shrink-0" />
        )}
        <span className="whitespace-nowrap truncate">{primaryLabel}</span>
      </button>

      {hasMenu && (
        <button
          type="button"
          disabled={isChevronDisabled}
          onClick={() => !isChevronDisabled && setOpen((v) => !v)}
          aria-haspopup="menu"
          aria-expanded={open}
          aria-label="Tùy chọn xuất khác"
          className={`inline-flex items-center justify-center w-8 h-8 rounded-r-lg border-l border-white/25 text-white transition-colors shrink-0 ${
            isChevronDisabled
              ? 'bg-[#087F5B]/55 cursor-not-allowed'
              : isBtnDisabled
                ? 'bg-[#087F5B]/65 hover:bg-[#087F5B]/85 cursor-pointer'
                : 'bg-[#087F5B] hover:bg-[#076C4D] active:bg-[#065A40] cursor-pointer shadow-xs'
          }`}
        >
          <span className="text-[11px] leading-none">{resolvedDropUp ? '▴' : '▾'}</span>
        </button>
      )}

      {open && hasMenu && (
        <div
          role="menu"
          className={`absolute right-0 w-72 max-w-[90vw] max-h-[65vh] overflow-y-auto rounded-xl border border-slate-200 bg-white shadow-xl z-50 py-1.5 ${
            resolvedDropUp ? 'bottom-full mb-1.5' : 'top-full mt-1.5'
          }`}
        >
          {menuItems.map((item, idx) => {
            if (item.divider && !item.label) {
              return <div key={item.id || `div-${idx}`} className="my-1 border-t border-slate-100" />;
            }
            return (
              <React.Fragment key={item.id || `item-${idx}`}>
                {item.divider && <div className="my-1 border-t border-slate-100" />}
                <button
                  type="button"
                  role="menuitem"
                  disabled={Boolean(item.disabled)}
                  onClick={() => {
                    if (item.disabled) return;
                    setOpen(false);
                    if (item.onClick) item.onClick();
                  }}
                  className={`w-full px-3 py-2 text-left transition-colors ${
                    item.disabled
                      ? 'opacity-45 cursor-not-allowed text-slate-400'
                      : 'text-slate-700 hover:bg-[#E6F4EF]/70 hover:text-[#087F5B] cursor-pointer'
                  }`}
                >
                  <span className="block text-xs font-bold leading-snug">{item.label}</span>
                  {item.sublabel && (
                    <span className="block text-[11px] text-slate-500 leading-snug mt-0.5">
                      {item.sublabel}
                    </span>
                  )}
                </button>
              </React.Fragment>
            );
          })}
        </div>
      )}
    </div>
  );
}

const QUICK_START_TASKS = [
  {
    id: 'namecard',
    title: 'Bình Cắt Xén / Namecard / Tờ rơi',
    desc: 'Dàn lưới tự động, bù xén, đánh dấu cắt 1 dao hoặc 2 dao.',
    icon: 'grid',
    badge: 'Phổ biến',
  },
  {
    id: 'sticker',
    title: 'Bình Tem Bế Tự Động',
    desc: 'Xếp tem nhãn tối ưu khổ giấy, boong định vị máy bế chính xác.',
    icon: 'sticker',
    badge: 'Máy bế',
  },
  {
    id: 'booklet',
    title: 'Bình Sách, Catalog & Tờ gấp 3D',
    desc: 'Đóng kim giữa, keo gáy, bù gáy creep và xem lật trang 3D.',
    icon: 'book',
    badge: '3D',
  },
  {
    id: 'dieline',
    title: 'Thiết Kế Khuôn Hộp Bao Bì 3D',
    desc: 'Tạo khuôn bế hộp theo kích thước thực và mô phỏng gấp 3D.',
    icon: 'box',
    badge: 'Bao bì',
  },
];

/**
 * 8. QuickStartEmptyState
 * Task-first empty state with drag-and-drop PDF/Image upload zone + 4 crisp quick-start cards.
 */
export function QuickStartEmptyState({ onPickTask, onFilesSelected }) {
  const [isDragging, setIsDragging] = useState(false);
  const fileInputRef = useRef(null);

  const emitFiles = (fileList) => {
    const files = Array.from(fileList || []);
    if (files.length > 0 && onFilesSelected) {
      onFilesSelected(files);
    }
  };

  const handleDragOver = (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (!isDragging) setIsDragging(true);
  };

  const handleDragLeave = (e) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
  };

  const handleDrop = (e) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
    if (e.dataTransfer && e.dataTransfer.files) {
      emitFiles(e.dataTransfer.files);
    }
  };

  return (
    <div className="w-full h-full flex items-center justify-center p-6 overflow-y-auto bg-[#F8FAFC]">
      <div className="w-full max-w-3xl space-y-5">
        <div className="text-center space-y-1">
          <h2 className="text-lg font-extrabold text-slate-800 tracking-tight">
            Bắt đầu nhanh bài in của bạn
          </h2>
          <p className="text-xs text-slate-500">
            Kéo thả file PDF/Ảnh vào đây hoặc chọn nhanh một tác vụ bên dưới
          </p>
        </div>

        {/* Drag & Drop Upload Zone */}
        <div
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          onClick={() => fileInputRef.current && fileInputRef.current.click()}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              if (fileInputRef.current) fileInputRef.current.click();
            }
          }}
          className={`flex flex-col items-center justify-center gap-2 px-6 py-7 rounded-2xl border-2 border-dashed transition-all cursor-pointer ${
            isDragging
              ? 'border-[#087F5B] bg-[#E6F4EF]/80 scale-[1.01]'
              : 'border-slate-300 bg-white hover:border-[#087F5B]/70 hover:bg-[#E6F4EF]/30'
          }`}
        >
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept=".pdf,application/pdf,image/*"
            className="hidden"
            onChange={(e) => {
              emitFiles(e.target.files);
              e.target.value = '';
            }}
          />
          <div className="w-11 h-11 rounded-xl bg-[#E6F4EF] text-[#087F5B] flex items-center justify-center">
            <PkIcon name="upload" className="w-5 h-5" />
          </div>
          <div className="text-center">
            <p className="text-sm font-bold text-slate-800">
              Kéo thả file PDF hoặc Ảnh vào đây
            </p>
            <p className="text-xs text-slate-500 mt-0.5">
              Hỗ trợ PDF nhiều trang, PNG, JPG — hoặc{' '}
              <span className="font-bold text-[#087F5B] underline underline-offset-2">
                chọn từ máy tính
              </span>
            </p>
          </div>
        </div>

        {/* 4 Quick-Start Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {QUICK_START_TASKS.map((task) => (
            <button
              key={task.id}
              type="button"
              onClick={() => onPickTask && onPickTask(task.id)}
              className="group flex items-start gap-3.5 p-4 rounded-xl border border-slate-200 bg-white hover:border-[#087F5B] hover:shadow-md text-left transition-all cursor-pointer"
            >
              <div className="w-10 h-10 rounded-xl bg-[#E6F4EF] text-[#087F5B] group-hover:bg-[#087F5B] group-hover:text-white flex items-center justify-center shrink-0 transition-colors">
                <PkIcon name={task.icon} className="w-5 h-5" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-extrabold text-slate-800 group-hover:text-[#087F5B] transition-colors">
                    {task.title}
                  </span>
                  <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-slate-100 text-slate-500 shrink-0">
                    {task.badge}
                  </span>
                </div>
                <p className="text-[11px] text-slate-500 leading-relaxed mt-1">{task.desc}</p>
              </div>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

/**
 * 9. QuickCutPresetCards
 * Visual SVG preset cards for Bình Cắt Xén: R2 / R4 / R8 / R16 / Namecard / Dutch Cut 2 mặt.
 */
export const CUT_QUICK_CARDS = Object.freeze([
  { id: 'r2', label: 'R2 (1×2)', hint: '2 con/tờ 325×430', cols: 2, rows: 1, layoutType: 'manual' },
  { id: 'r4', label: 'R4 (2×2)', hint: '4 con/tờ 325×430', cols: 2, rows: 2, layoutType: 'manual' },
  { id: 'r8', label: 'R8 (4×2)', hint: '8 con/tờ 325×430', cols: 4, rows: 2, layoutType: 'manual' },
  { id: 'r16', label: 'R16 (4×4)', hint: '16 con/tờ 325×430', cols: 4, rows: 4, layoutType: 'manual' },
  { id: 'namecard', label: 'Namecard', hint: '90×54 · Lưới chuẩn', cols: 0, rows: 0, layoutType: 'optimal' },
  { id: 'dutch2m', label: 'Dutch Cut 2M', hint: '0°+90° · 2 mặt', cols: 0, rows: 0, layoutType: 'optimal' },
]);

export function QuickCutPresetCards({ activeId = '', onSelect }) {
  const renderSvg = (id) => {
    if (id === 'r2') {
      return (
        <svg viewBox="0 0 44 28" className="w-10 h-6" fill="none">
          <rect x="2" y="2" width="18" height="24" rx="1.5" stroke="currentColor" strokeWidth="1.4" fill="currentColor" fillOpacity="0.1" />
          <rect x="24" y="2" width="18" height="24" rx="1.5" stroke="currentColor" strokeWidth="1.4" fill="currentColor" fillOpacity="0.1" />
        </svg>
      );
    }
    if (id === 'r4') {
      return (
        <svg viewBox="0 0 44 28" className="w-10 h-6" fill="none">
          <rect x="2" y="2" width="18" height="11" rx="1.2" stroke="currentColor" strokeWidth="1.3" fill="currentColor" fillOpacity="0.1" />
          <rect x="24" y="2" width="18" height="11" rx="1.2" stroke="currentColor" strokeWidth="1.3" fill="currentColor" fillOpacity="0.1" />
          <rect x="2" y="15" width="18" height="11" rx="1.2" stroke="currentColor" strokeWidth="1.3" fill="currentColor" fillOpacity="0.1" />
          <rect x="24" y="15" width="18" height="11" rx="1.2" stroke="currentColor" strokeWidth="1.3" fill="currentColor" fillOpacity="0.1" />
        </svg>
      );
    }
    if (id === 'r8') {
      return (
        <svg viewBox="0 0 44 28" className="w-10 h-6" fill="none">
          {[0, 1, 2, 3].map((c) =>
            [0, 1].map((r) => (
              <rect key={`${c}-${r}`} x={2 + c * 10.5} y={2 + r * 13} width="8.5" height="11" rx="1" stroke="currentColor" strokeWidth="1.15" fill="currentColor" fillOpacity="0.1" />
            ))
          )}
        </svg>
      );
    }
    if (id === 'r16') {
      return (
        <svg viewBox="0 0 44 28" className="w-10 h-6" fill="none">
          {[0, 1, 2, 3].map((c) =>
            [0, 1, 2, 3].map((r) => (
              <rect key={`${c}-${r}`} x={2 + c * 10.5} y={2 + r * 6.3} width="8.5" height="4.8" rx="0.7" stroke="currentColor" strokeWidth="1" fill="currentColor" fillOpacity="0.12" />
            ))
          )}
        </svg>
      );
    }
    if (id === 'namecard') {
      return (
        <svg viewBox="0 0 44 28" className="w-10 h-6" fill="none">
          {[0, 1, 2].map((c) =>
            [0, 1, 2].map((r) => (
              <rect key={`${c}-${r}`} x={2 + c * 13.8} y={2 + r * 8.5} width="11.8" height="6.8" rx="1" stroke="currentColor" strokeWidth="1.15" fill="currentColor" fillOpacity="0.1" />
            ))
          )}
        </svg>
      );
    }
    return (
      <svg viewBox="0 0 44 28" className="w-10 h-6" fill="none">
        <rect x="2" y="2" width="13" height="11" rx="1" stroke="currentColor" strokeWidth="1.2" fill="currentColor" fillOpacity="0.1" />
        <rect x="17" y="2" width="13" height="11" rx="1" stroke="currentColor" strokeWidth="1.2" fill="currentColor" fillOpacity="0.1" />
        <rect x="2" y="15" width="13" height="11" rx="1" stroke="currentColor" strokeWidth="1.2" fill="currentColor" fillOpacity="0.1" />
        <rect x="17" y="15" width="13" height="11" rx="1" stroke="currentColor" strokeWidth="1.2" fill="currentColor" fillOpacity="0.1" />
        <rect x="33" y="2" width="9" height="11" rx="1" stroke="#d97706" strokeWidth="1.3" fill="#d97706" fillOpacity="0.15" />
        <rect x="33" y="15" width="9" height="11" rx="1" stroke="#d97706" strokeWidth="1.3" fill="#d97706" fillOpacity="0.15" />
      </svg>
    );
  };

  return (
    <div className="grid grid-cols-3 gap-1.5" role="radiogroup" aria-label="Mẫu bình cắt xén nhanh">
      {CUT_QUICK_CARDS.map((card) => {
        const active = activeId === card.id;
        return (
          <button
            key={card.id}
            type="button"
            role="radio"
            aria-checked={active}
            title={card.hint}
            data-testid={`cut-quick-card-${card.id}`}
            onClick={() => onSelect && onSelect(card.id)}
            className={`flex flex-col items-center justify-center gap-0.5 px-1.5 py-1.5 rounded-lg border transition-all cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[#087F5B] ${
              active ? ACTIVE_CARD_CLS : IDLE_CARD_CLS
            }`}
          >
            {renderSvg(card.id)}
            <span className="text-[10px] font-bold leading-tight text-center">{card.label}</span>
          </button>
        );
      })}
    </div>
  );
}

/**
 * 10. StickerLayoutCardPicker
 * 4 visual SVG cards for Bình Tem Bế: Lưới thẳng / Tự xoay 0–90° / Tổ Ong / Lồng ghép.
 */
export function StickerLayoutCardPicker({ value = 'optimal', allowNesting = true, onChange }) {
  const options = [
    {
      id: 'simple',
      label: 'Lưới thẳng',
      tip: 'Xếp hàng cột thẳng hàng (0°). Nhanh, thẳng tắp, phù hợp tem vuông/chữ nhật hoặc bế 1 dao chung đường.',
      svg: (
        <svg viewBox="0 0 40 26" className="w-8 h-5" fill="none">
          {[0, 1, 2].map((c) =>
            [0, 1].map((r) => (
              <rect key={`${c}-${r}`} x={3 + c * 12} y={3 + r * 11} width="9.5" height="8.5" rx="1.2" stroke="currentColor" strokeWidth="1.3" fill="currentColor" fillOpacity="0.1" />
            ))
          )}
        </svg>
      ),
    },
    {
      id: 'optimal',
      label: 'Tự xoay 0–90°',
      tip: 'Tự động thử xoay tem 0° và 90° (kết hợp dải ngang/dọc) để xếp được nhiều tem nhất trên tờ giấy.',
      svg: (
        <svg viewBox="0 0 40 26" className="w-8 h-5" fill="none">
          <rect x="3" y="3" width="11" height="8.5" rx="1.2" stroke="currentColor" strokeWidth="1.3" fill="currentColor" fillOpacity="0.1" />
          <rect x="16" y="3" width="11" height="8.5" rx="1.2" stroke="currentColor" strokeWidth="1.3" fill="currentColor" fillOpacity="0.1" />
          <rect x="3" y="14" width="11" height="8.5" rx="1.2" stroke="currentColor" strokeWidth="1.3" fill="currentColor" fillOpacity="0.1" />
          <rect x="16" y="14" width="11" height="8.5" rx="1.2" stroke="currentColor" strokeWidth="1.3" fill="currentColor" fillOpacity="0.1" />
          <rect x="29.5" y="3" width="7.5" height="19.5" rx="1.2" stroke="currentColor" strokeWidth="1.3" strokeDasharray="2 1.2" fill="currentColor" fillOpacity="0.16" />
        </svg>
      ),
    },
    {
      id: 'honeycomb',
      label: 'Tổ Ong',
      tip: 'Xếp so le kiểu tổ ong lục giác. Tiết kiệm giấy tối đa cho tem tròn, bầu dục (oval) hoặc lục giác.',
      svg: (
        <svg viewBox="0 0 40 26" className="w-8 h-5" fill="none">
          <circle cx="9" cy="8" r="4.5" stroke="currentColor" strokeWidth="1.3" fill="currentColor" fillOpacity="0.1" />
          <circle cx="20" cy="8" r="4.5" stroke="currentColor" strokeWidth="1.3" fill="currentColor" fillOpacity="0.1" />
          <circle cx="31" cy="8" r="4.5" stroke="currentColor" strokeWidth="1.3" fill="currentColor" fillOpacity="0.1" />
          <circle cx="14.5" cy="18" r="4.5" stroke="currentColor" strokeWidth="1.3" fill="currentColor" fillOpacity="0.16" />
          <circle cx="25.5" cy="18" r="4.5" stroke="currentColor" strokeWidth="1.3" fill="currentColor" fillOpacity="0.16" />
        </svg>
      ),
    },
    ...(allowNesting
      ? [
          {
            id: 'nesting',
            label: 'Lồng ghép',
            tip: 'Tự động xoay (0°/90°/180°/270°) và lồng các tem dáng tự do khít vào hốc trống của nhau để tận dụng tối đa khổ decal.',
            svg: (
              <svg viewBox="0 0 40 26" className="w-8 h-5" fill="none">
                <path d="M4 21 L12 5 L20 21 Z" stroke="currentColor" strokeWidth="1.3" fill="currentColor" fillOpacity="0.1" />
                <path d="M16 5 L24 21 L32 5 Z" stroke="currentColor" strokeWidth="1.3" fill="currentColor" fillOpacity="0.16" />
                <circle cx="34" cy="18" r="3.5" stroke="currentColor" strokeWidth="1.3" fill="currentColor" fillOpacity="0.12" />
              </svg>
            ),
          },
        ]
      : []),
  ];

  return (
    <div className="grid grid-cols-2 gap-1.5" role="radiogroup" aria-label="Kiểu xếp tem">
      {options.map((opt) => {
        const active = value === opt.id;
        return (
          <div key={opt.id} className="relative">
            <button
              type="button"
              role="radio"
              aria-checked={active}
              data-testid={`sticker-layout-card-${opt.id}`}
              onClick={() => onChange && onChange(opt.id)}
              className={`w-full flex items-center justify-between gap-1.5 px-2 py-1.5 rounded-lg border text-left transition-all cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[#087F5B] ${
                active ? ACTIVE_CARD_CLS : IDLE_CARD_CLS
              }`}
            >
              <span className="flex items-center gap-1.5 min-w-0">
                <span className="shrink-0">{opt.svg}</span>
                <span className="text-[11px] font-bold leading-tight truncate">{opt.label}</span>
              </span>
              <HoverHelpBadge
                ariaLabel={`Giải thích: ${opt.label}`}
                widthPx={230}
                stopPropagation
                className="inline-flex items-center justify-center shrink-0 w-4 h-4 rounded-full border border-current/35 text-[9.5px] font-extrabold opacity-70 hover:opacity-100 cursor-help"
              >
                <span className="block font-bold text-emerald-300 mb-0.5">{opt.label}</span>
                {opt.tip}
              </HoverHelpBadge>
            </button>
          </div>
        );
      })}
    </div>
  );
}

/**
 * 11. DuplexFlipDiagram
 * Clear visual schematic of sheet flip axis (Trái ↔ Phải vs Đầu ↔ Chân) + Back text reading direction.
 */
export function DuplexFlipDiagram({ mirrorAxis = 'horizontal', mirrorArtwork = false }) {
  const isVert = mirrorAxis === 'vertical';
  return (
    <div className="rounded-lg border border-slate-200 bg-white p-2 flex items-center gap-2.5 text-[10px]">
      <svg viewBox="0 0 76 42" className="w-[72px] h-[40px] shrink-0 text-[#087F5B]" fill="none">
        <rect x="3" y="4" width="28" height="34" rx="2" stroke="#64748B" strokeWidth="1.3" fill="#F8FAFC" />
        <text x="8" y="18" fontSize="8" fontWeight="700" fill="#0F172A">ABC</text>
        <text x="9" y="31" fontSize="6.5" fontWeight="700" fill="#64748B">TRƯỚC</text>
        {isVert ? (
          <path d="M33 21 H43 M38 14 L38 28 M35.5 25 L38 28.5 L40.5 25" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        ) : (
          <path d="M33 21 H43 M40 18 L43.5 21 L40 24 M36 18 L32.5 21 L36 24" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        )}
        <rect x="45" y="4" width="28" height="34" rx="2" stroke="currentColor" strokeWidth="1.4" fill="#DDF5EC" fillOpacity="0.45" />
        <g transform={mirrorArtwork ? 'translate(73,0) scale(-1,1)' : undefined}>
          <text x={mirrorArtwork ? '8' : '50'} y={isVert && !mirrorArtwork ? '27' : '18'} fontSize="8" fontWeight="700" fill="#064E3B">
            ABC
          </text>
        </g>
        <text x="53" y="34" fontSize="6.5" fontWeight="700" fill="#064E3B">SAU</text>
      </svg>
      <div className="min-w-0 leading-snug text-slate-600">
        <div className="font-bold text-slate-800">
          {isVert ? 'Lật dọc (Đầu ↔ Chân)' : 'Lật ngang (Trái ↔ Phải)'}
        </div>
        <div>
          Vị trí tem đảo theo trục tờ · Chữ mặt sau:{' '}
          <strong className="text-[#064E3B]">{mirrorArtwork ? 'Phản chiếu gương' : 'Đọc thuận'}</strong>
        </div>
      </div>
    </div>
  );
}
