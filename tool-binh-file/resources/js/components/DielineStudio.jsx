import { saveAnchor } from '../engine/desktopExport.js';
import { pngFeature } from '../engine/exportPolicy.mjs';
import React, { useState, useMemo, useEffect, useRef } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import { DIELINE_TEMPLATES, generateDieline, exportDielineSvg } from '../engine/dielineEngine';
import { transferEcmaTemplateParams, validateBoxDimensions } from '../engine/phase11Dot3Helpers.js';
import { exportDielinePdf, exportImposedDielinePdf } from '../engine/dielinePdfExporter';
import { PAPER_SIZES, solveDutchCut, solveSimpleGrid } from '../engine/impositionEngine';
import { useDragPan } from '../hooks/useDragPan';
import { PkIcon } from './PrintKitUI';

const Box3DViewer = React.lazy(() => import('./Box3DViewer'));

import { PAPER_MATERIALS, FINISH_MODES } from '../engine/boxMaterials';
import { ViewCube, FaceEditor, CollisionReport } from './BoxTools';
import { useBoxArtwork } from '../hooks/useBoxArtwork';
export { PAPER_MATERIALS, FINISH_MODES };

const emptyLayers = {};
const PANEL_VI_LABELS = {
  back: 'Mặt sau',
  front: 'Mặt trước',
  left: 'Mặt trái',
  right: 'Mặt phải',
  glue: 'Tai dán',
  top: 'Nắp trên',
  top_tuck: 'Lưỡi gài trên',
  top_lid: 'Nắp trên',
  bottom: 'Nắp đáy',
  bot_tuck: 'Lưỡi gài đáy',
  bottom_lid: 'Nắp đáy',
  dust_tl: 'Tai bụi trên',
  dust_tr: 'Tai bụi trên',
  dust_bl: 'Tai bụi dưới',
  dust_br: 'Tai bụi dưới',
  base: 'Đáy hộp',
  wall_top: 'Vách trên',
  wall_bot: 'Vách dưới',
  wall_left: 'Vách trái',
  wall_right: 'Vách phải',
  bot_main: 'Đáy gập',
};

function friendlyPanelName(node) {
  if (node.label) return node.label;
  if (node.name) return node.name;
  const id = String(node.id || '').toLowerCase();
  for (const [k, v] of Object.entries(PANEL_VI_LABELS)) {
    if (id === k || id.includes(k)) return v;
  }
  return id.replace(/[_-]+/g, ' ').trim() || 'Mặt hộp';
}

function flattenPanels(node, out = []) {
  if (!node) return out;
  if (Array.isArray(node.polygon) && node.polygon.length >= 3) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const [x, y] of node.polygon) {
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
    const w = Math.round((maxX - minX) * 10) / 10;
    const h = Math.round((maxY - minY) * 10) / 10;
    out.push({
      id: node.id || `p-${out.length}`,
      label: friendlyPanelName(node),
      polygon: node.polygon,
      pointsStr: node.polygon.map(([x, y]) => `${x},${y}`).join(' '),
      cx: (minX + maxX) / 2,
      cy: (minY + maxY) / 2,
      minX,
      minY,
      maxX,
      maxY,
      w,
      h,
      area: w * h,
    });
  }
  for (const ch of node.children || []) {
    flattenPanels(ch, out);
  }
  return out;
}

pdfjsLib.GlobalWorkerOptions.workerSrc = '/pdf.worker.mjs';

export default function DielineStudio({
  templateId,
  onChangeTemplate,
  onOpenLibrary,
  onOpenImpose,
  settingsCollapsed = false,
  onToggleSettings,
  isFocusMode = false,
  onToggleFocusMode,
}) {
  const tpl = DIELINE_TEMPLATES[templateId] || DIELINE_TEMPLATES.ste;
  const [params, setParams] = useState(tpl.defaults);
  const [dimensionMode, setDimensionMode] = useState('production'); // 'production' | 'inner' | 'outer'
  const [materialKey, setMaterialKey] = useState('ivory');
  const [canvasMode, setCanvasMode] = useState('2d'); // '2d' | '3d' | 'split' | 'impose'
  const [zoom2D, setZoom2D] = useState(1.0);

  // Dieline Sheet Imposition Settings (for 'impose' tab)
  const [imposePaperKey, setImposePaperKey] = useState('K65x86');
  const [imposeGapMm, setImposeGapMm] = useState(5);
  const [imposeMarginMm, setImposeMarginMm] = useState(10);
  const [imposeDutchCut, setImposeDutchCut] = useState(true);
  const [imposeFlip180, setImposeFlip180] = useState(true);

  // 3D Controls
  const [foldProgress, setFoldProgress] = useState(1);
  const [expanded3D, setExpanded3D] = useState(false);
  const cubeRef = useRef(null);
  const [selectedId,setSelectedId]=useState(null);
  const [designs,setDesigns]=useState({});
  const layers=designs[templateId] || emptyLayers;
  const [report,setReport]=useState(null);
  const [warningIds,setWarningIds]=useState(null);
  const [pngSize,setPngSize]=useState(2048);
  const [savingPng,setSavingPng]=useState(false);
  const [textureState,setTextureState]=useState('loading');
  const [technical, setTechnical] = useState(false);
  const [showGrid, setShowGrid] = useState(true);
  const [exportError, setExportError] = useState('');
  const [savingGlb,setSavingGlb] = useState(false);
  const liveFold = useRef(1);
  const [viewRevision, setViewRevision] = useState(0);
  const [displayOpen, setDisplayOpen] = useState(false);
  const displayRef = useRef(null);
  useEffect(() => {
    const escape = e => {
      if (e.key !== 'Escape') return;
      if (displayOpen) setDisplayOpen(false);
      else if(selectedId) setSelectedId(null);
      else if(report) {setReport(null);setWarningIds(null);}
      else setExpanded3D(false);
    };
    const dismiss = e => {
      if (!displayRef.current?.contains(e.target)) setDisplayOpen(false);
    };
    window.addEventListener('keydown', escape);
    window.addEventListener('pointerdown', dismiss);
    return () => {
      window.removeEventListener('keydown', escape);
      window.removeEventListener('pointerdown', dismiss);
    };
  }, [displayOpen,selectedId,report]);
  const [isAnimating, setIsAnimating] = useState(false);
  const [cameraPreset, setCameraPreset] = useState('iso');
  const [autoRotate, setAutoRotate] = useState(false);
  const [showEdges3D, setShowEdges3D] = useState(true);
  const [xray, setXray] = useState(false);
  const [showLabels3D, setShowLabels3D] = useState(false);
  const [finishMode, setFinishMode] = useState('standard');
  const [hoveredPanelId, setHoveredPanelId] = useState(null);
  const [showPanelLabels2D, setShowPanelLabels2D] = useState(true);
  const box3DRef = useRef(null);
  const animRafRef = useRef(0);
  const animActiveRef = useRef(false);
  const pan2D = useDragPan();
  const panSheet = useDragPan();

  // Artwork & Export (Outer + Inner)
  const [artworkDataUrl, setArtworkDataUrl] = useState(null);
  const [artworkName, setArtworkName] = useState('');
  const [innerArtworkDataUrl, setInnerArtworkDataUrl] = useState(null);
  const [innerArtworkName, setInnerArtworkName] = useState('');
  const [exporting, setExporting] = useState(false);

  const prevTemplateRef = useRef(templateId);
  const pendingRestoreParamsRef = useRef(null);
  const [ecmaTransferNotice, setEcmaTransferNotice] = useState(null);

  // Preserve compatible box dimensions when switching ECMA templates & allow 1-click undo
  useEffect(() => {
    if (pendingRestoreParamsRef.current) {
      const restored = pendingRestoreParamsRef.current;
      pendingRestoreParamsRef.current = null;
      prevTemplateRef.current = templateId;
      setParams(restored);
      setEcmaTransferNotice(null);
      return;
    }
    if (prevTemplateRef.current === templateId) return;
    const prevId = prevTemplateRef.current;
    prevTemplateRef.current = templateId;
    setParams((curParams) => {
      const transferred = transferEcmaTemplateParams({
        prevTemplateId: prevId,
        prevParams: curParams,
        nextTemplateId: templateId,
        templates: DIELINE_TEMPLATES,
      });
      setEcmaTransferNotice({
        notice: transferred.notice,
        undoSnapshot: transferred.undoSnapshot,
      });
      return transferred.nextParams;
    });
  }, [templateId]);

  const boxValidation = useMemo(
    () => validateBoxDimensions(params, templateId),
    [params, templateId]
  );

  const dieline = useMemo(() => generateDieline(templateId, params, dimensionMode), [templateId, params, dimensionMode]);
  const flatPanels = useMemo(() => flattenPanels(dieline.rootPanel), [dieline]);
  const artwork=useBoxArtwork(artworkDataUrl,layers,flatPanels,dieline.bounds);
  const selected=flatPanels.find(p=>p.id===selectedId);
  const blocked=savingPng || savingGlb || textureState!=='ready' || artwork.busy || !!artwork.error;
  const patchLayer=patch=>setDesigns(prev=>{
    const sheet=prev[templateId] || {};
    return {...prev,[templateId]:{...sheet,[selectedId]:{...sheet[selectedId],...patch}}};
  });
  const closeReport=()=>{setReport(null);setWarningIds(null);};
  useEffect(()=>{setSelectedId(null);closeReport();},[templateId,canvasMode]);
  useEffect(()=>{closeReport();},[dieline]);
  const pickPanel=id=>{
    closeReport();
    setAutoRotate(false);
    if(isAnimating) foldTo(liveFold.current);
    setSelectedId(id);
  };
  const jumpHit=hit=>{
    foldTo(hit.step/100);
    setWarningIds(hit.ids);
    chooseView('iso');
  };
  const scan=()=>{
    setSelectedId(null);
    foldTo(foldProgress);
    const result=box3DRef.current?.scan();
    if(!result) return;
    setReport(result);
    if(result.length) jumpHit(result[0]);
  };
  const hoveredPanel = useMemo(
    () => flatPanels.find((p) => p.id === hoveredPanelId) || null,
    [flatPanels, hoveredPanelId]
  );

  // Compute full imposed sheet plan for THIS dieline on the selected press sheet
  const dielineSheetPlan = useMemo(() => {
    const pPreset = PAPER_SIZES[imposePaperKey] || PAPER_SIZES.K65x86;
    const sheetW = Math.max(pPreset.width, pPreset.height);
    const sheetH = Math.min(pPreset.width, pPreset.height);
    const margin = Math.max(0, Number(imposeMarginMm) || 0);
    const gap = Math.max(0, Number(imposeGapMm) || 0);
    const availW = Math.max(20, sheetW - margin * 2);
    const availH = Math.max(20, sheetH - margin * 2);
    const bw = dieline.bounds.width;
    const bh = dieline.bounds.height;

    const solved = imposeDutchCut
      ? solveDutchCut(availW, availH, bw, bh, gap, gap, gap)
      : solveSimpleGrid(availW, availH, bw, bh, gap, gap);

    const rawPlacements = [];
    for (let r = 0; r < solved.primary.rows; r++) {
      for (let c = 0; c < solved.primary.cols; c++) {
        const rot = imposeFlip180 && (r + c) % 2 === 1 ? 180 : 0;
        rawPlacements.push({ x: c * (bw + gap), y: r * (bh + gap), w: bw, h: bh, rotate: rot });
      }
    }
    const hasPrimary = solved.primary.cols > 0 && solved.primary.rows > 0;
    const offX = solved.splitAxis === 'vertical' && hasPrimary ? solved.usedPrimarySpan + solved.subBlockGap : 0;
    const offY = solved.splitAxis === 'horizontal' && hasPrimary ? solved.usedPrimarySpan + solved.subBlockGap : 0;

    for (let r = 0; r < solved.secondary.rows; r++) {
      for (let c = 0; c < solved.secondary.cols; c++) {
        const rot = imposeFlip180 && (r + c) % 2 === 1 ? 270 : 90;
        rawPlacements.push({ x: offX + c * (bh + gap), y: offY + r * (bw + gap), w: bh, h: bw, rotate: rot });
      }
    }

    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of rawPlacements) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x + p.w > maxX) maxX = p.x + p.w;
      if (p.y + p.h > maxY) maxY = p.y + p.h;
    }
    const dx = margin + (availW - (maxX - minX)) / 2 - minX;
    const dy = margin + (availH - (maxY - minY)) / 2 - minY;
    const placements = rawPlacements.map((p) => ({ ...p, x: p.x + dx, y: p.y + dy }));

    const areaBlank = bw * bh;
    const utilPct = Math.min(100, Math.round(((placements.length * areaBlank) / (sheetW * sheetH)) * 1000) / 10);
    const wastePct = Math.max(0, Math.round((100 - utilPct) * 10) / 10);

    return {
      sheetDim: { width: sheetW, height: sheetH },
      placements,
      count: placements.length,
      utilPct,
      wastePct,
    };
  }, [dieline, imposePaperKey, imposeGapMm, imposeMarginMm, imposeDutchCut, imposeFlip180]);

  const sheetStats = {
    count: dielineSheetPlan.count,
    utilPct: dielineSheetPlan.utilPct,
    wastePct: dielineSheetPlan.wastePct,
    sheetLabel: `${dielineSheetPlan.sheetDim.width}×${dielineSheetPlan.sheetDim.height}`,
  };

  useEffect(() => {
    if (!isAnimating) {
      animActiveRef.current = false;
      if (animRafRef.current) {
        cancelAnimationFrame(animRafRef.current);
        animRafRef.current = 0;
      }
      return;
    }
    animActiveRef.current = true;
    let dir = foldProgress >= 0.99 ? -1 : 1;
    let cur = foldProgress;
    let lastStateSync = 0;
    let previous = performance.now();
    const tick = (now) => {
      if (!animActiveRef.current) return;
      cur += dir * Math.max(0, Math.min(100, now - previous)) / 2400;
      previous = now;
      if (cur >= 1) {
        cur = 1;
        dir = -1;
      } else if (cur <= 0) {
        cur = 0;
        dir = 1;
      }
      // Drive the 3D scene directly every frame; sync React state (slider) only ~8x/sec
      liveFold.current = cur;
      box3DRef.current?.setFold?.(cur);
      if (now - lastStateSync > 120) {
        lastStateSync = now;
        setFoldProgress(cur);
      }
      if (animActiveRef.current) {
        animRafRef.current = requestAnimationFrame(tick);
      }
    };
    animRafRef.current = requestAnimationFrame(tick);
    return () => {
      animActiveRef.current = false;
      if (animRafRef.current) {
        cancelAnimationFrame(animRafRef.current);
        animRafRef.current = 0;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAnimating]);

  const foldTo = (value) => {
    setWarningIds(null);
    animActiveRef.current = false;
    if (animRafRef.current) {
      cancelAnimationFrame(animRafRef.current);
      animRafRef.current = 0;
    }
    setIsAnimating(false);
    liveFold.current = value;
    box3DRef.current?.setFold(value);
    setFoldProgress(value);
  };
  const chooseView = preset => {
    setAutoRotate(false);
    setCameraPreset(preset);
    setViewRevision(v=>v+1);
  };
  const updateParam = (key, value) => {
    setParams((prev) => ({ ...prev, [key]: Math.max(0, parseFloat(value) || 0) }));
  };

  const renderUploadToDataUrl = async (file) => {
    if (file.type === 'application/pdf') {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const isLocal = window.location.hostname === '127.0.0.1' || window.location.hostname === 'localhost';
      const pdf = await pdfjsLib.getDocument({
        data: bytes,
        cMapUrl: isLocal ? '/cmaps/' : 'https://cdn.jsdelivr.net/npm/pdfjs-dist@6.0.227/cmaps/',
        cMapPacked: true,
      }).promise;
      const page = await pdf.getPage(1);
      const vp = page.getViewport({ scale: 2.5 });
      const canvas = document.createElement('canvas');
      canvas.width = vp.width;
      canvas.height = vp.height;
      await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
      return canvas.toDataURL('image/png');
    }
    return await new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.readAsDataURL(file);
    });
  };

  const handleArtworkUpload = async (file, side = 'outer') => {
    if (!file) return;
    const url = await renderUploadToDataUrl(file);
    if (side === 'inner') {
      setInnerArtworkName(file.name);
      setInnerArtworkDataUrl(url);
    } else {
      setArtworkName(file.name);
      setArtworkDataUrl(url);
    }
  };

  const uploadFace=async file=>{
    if(!file) return;
    try {
      setExportError('');
      const url=await renderUploadToDataUrl(file);
      patchLayer({url,name:file.name,scale:100,x:0,y:0,turn:0,fit:'contain'});
    } catch {
      setExportError('Không đọc được thiết kế cho mặt này.');
    }
  };
  const handleCapturePng3D = async () => {
    setSavingPng(true);
    setExportError('');
    try {
      const blob=await box3DRef.current?.capturePng(pngSize);
      if (!blob) throw new Error('PNG');
      const url=URL.createObjectURL(blob);
      const a=document.createElement('a');
      a.href=url;
      a.download='Mockup3D_'+tpl.code+'_'+pngSize+'px.png';
      await saveAnchor(a,pngFeature(pngSize));
      setTimeout(()=>URL.revokeObjectURL(url),3000);
    } catch {
      setExportError('Không xuất được PNG. Kiểm tra ảnh hoặc thử độ phân giải thấp hơn.');
    } finally {setSavingPng(false);}
  };

  const handleExportGlb = async () => {
    setExportError('');
    setSavingGlb(true);
    try {
      const buffer = await box3DRef.current?.exportGlb?.();
      if (!buffer) return setExportError('Mô hình chưa sẵn sàng để xuất GLB.');
      const blob = new Blob([buffer], { type: 'model/gltf-binary' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${tpl.code}_${params.L}x${params.W}x${params.H}mm.glb`;
      document.body.appendChild(a);
      await saveAnchor(a,{kind:'model'});
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      console.error('Export GLB error:', err);
      setExportError('Không thể xuất mô hình GLB. Hãy kiểm tra lại mẫu hộp.');
    } finally {
      setSavingGlb(false);
    }
  };

  const handleExportPdf = async () => {
    setExporting(true);
    try {
      const bytes =
        canvasMode === 'impose'
          ? await exportImposedDielinePdf(dieline, dielineSheetPlan.sheetDim, dielineSheetPlan.placements)
          : await exportDielinePdf(dieline, artwork.url);
      const blob = new Blob([bytes], { type: 'application/pdf' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download =
        canvasMode === 'impose'
          ? `BinhKhuon_${tpl.code}_${dielineSheetPlan.count}up_${dielineSheetPlan.sheetDim.width}x${dielineSheetPlan.sheetDim.height}.pdf`
          : `${tpl.code}_${params.L}x${params.W}x${params.H}mm.pdf`;
      document.body.appendChild(a);
      await saveAnchor(a,{kind:'dieline'});
      a.remove();
      URL.revokeObjectURL(url);
    } finally {
      setExporting(false);
    }
  };

  const handleExportSvg = async () => {
    const svgText = exportDielineSvg(dieline);
    const blob = new Blob([svgText], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${tpl.code}_${params.L}x${params.W}x${params.H}mm.svg`;
    document.body.appendChild(a);
    await saveAnchor(a,{kind:'dieline'});
    a.remove();
    URL.revokeObjectURL(url);
  };

  const matInfo = PAPER_MATERIALS[materialKey] || PAPER_MATERIALS.ivory;

  return (
    <div className="flex flex-1 min-w-0 h-full overflow-hidden">
      {/* 1. LEFT: CENTER MAIN CANVAS */}
      <main className="flex-1 min-w-0 bg-[#1e232a] flex flex-col overflow-hidden">
        {/* Canvas Top Bar */}
        <div className="min-h-[40px] px-3 py-1 bg-[#F8FAFC] border-b border-[#E2E8F0] flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-1 bg-[#E2E8F0]/70 p-0.5 rounded-lg">
            {[
              ['2d', 'Khuôn 2D'],
              ['3d', 'Mô phỏng 3D'],
              ['split', 'Song song 2D + 3D'],
              ['impose', 'Bình khuôn'],
            ].map(([k, label]) => (
              <button
                key={k}
                onClick={() => {
                  setCanvasMode(k);
                  setIsAnimating(false);
                  setHoveredPanelId(null);
                  setDisplayOpen(false);
                }}
                className={`px-2.5 py-1 rounded-md text-xs font-semibold transition-all cursor-pointer ${
                  canvasMode === k ? 'bg-white text-[#087F5B] shadow-2xs' : 'text-[#64748B] hover:text-[#17212F]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2">
            {(canvasMode === '2d' || canvasMode === 'split') && (
              <button
                onClick={() => setShowPanelLabels2D((v) => !v)}
                className={`px-2 py-1 rounded-md border text-[11px] font-semibold cursor-pointer ${
                  showPanelLabels2D
                    ? 'bg-[#DDF5EC] border-[#087F5B]/30 text-[#064E3B]'
                    : 'bg-white border-[#E2E8F0] text-[#64748B]'
                }`}
              >
                Nhãn mặt hộp
              </button>
            )}
            {canvasMode !== '3d' && (
              <div className="flex items-center gap-1 bg-white border border-[#E2E8F0] rounded-md px-1.5 py-0.5 text-xs font-mono text-[#64748B]">
                <button onClick={() => setZoom2D(1.0)} className="px-1.5 hover:text-[#087F5B] font-sans font-semibold cursor-pointer">
                  Vừa khung
                </button>
                <button onClick={() => setZoom2D(2.0)} className="px-1.5 hover:text-[#087F5B] text-[11px] cursor-pointer">
                  200%
                </button>
                <button onClick={() => setZoom2D((z) => Math.max(0.4, Math.round((z - 0.2) * 100) / 100))} className="px-1.5 hover:text-[#17212F] cursor-pointer">
                  −
                </button>
                <span className="min-w-[44px] text-center font-bold text-[#087F5B]">{Math.round(zoom2D * 100)}%</span>
                <button onClick={() => setZoom2D((z) => Math.min(8.0, Math.round((z + 0.2) * 100) / 100))} className="px-1.5 hover:text-[#17212F] cursor-pointer">
                  +
                </button>
              </div>
            )}
            {isFocusMode && typeof onToggleFocusMode === 'function' && (
              <button
                type="button"
                onClick={onToggleFocusMode}
                title="Thoát chế độ toàn màn hình và khôi phục bảng điều khiển (Esc)"
                className="h-7 px-2.5 rounded-md bg-[#0F172A] hover:bg-[#1E293B] text-white text-[11px] font-semibold flex items-center gap-1.5 cursor-pointer shadow-xs transition-colors"
              >
                <PkIcon name="close" className="w-3 h-3" />
                <span>Thoát toàn màn hình (Esc)</span>
              </button>
            )}
            {!isFocusMode && settingsCollapsed && typeof onToggleSettings === 'function' && (
              <button
                type="button"
                onClick={onToggleSettings}
                title="Mở lại bảng thông số Khuôn Bế"
                className="h-7 px-2.5 rounded-md bg-white hover:bg-[#DDF5EC] border border-[#087F5B]/40 text-[#064E3B] text-[11px] font-semibold flex items-center gap-1 cursor-pointer shadow-2xs transition-colors"
              >
                <PkIcon name="chevronsLeft" className="w-3.5 h-3.5 text-[#087F5B]" />
                <span>Thông số</span>
              </button>
            )}
          </div>
        </div>

        {/* Canvas Body */}
        <div className={`flex-1 min-h-0 grid ${canvasMode === 'split' ? 'grid-cols-1 grid-rows-2 lg:grid-cols-2 lg:grid-rows-1 divide-y lg:divide-y-0 lg:divide-x divide-[#334155]' : 'grid-cols-1'}`}>
          {(canvasMode === '2d' || canvasMode === 'split') && (
            <div
              ref={pan2D.ref}
              onMouseDown={pan2D.onMouseDown}
              onWheel={(e) => {
                e.preventDefault();
                const delta = e.deltaY < 0 ? 0.2 : -0.2;
                setZoom2D((z) => Math.round(Math.min(8.0, Math.max(0.4, z + delta)) * 100) / 100);
              }}
              title="Kéo chuột trái để di chuyển · Cuộn chuột để Phóng to / Thu nhỏ khuôn 2D"
              className={`relative flex min-h-0 min-w-0 px-4 py-12 overflow-auto bg-[#1e232a] select-none ${
                pan2D.isPanning ? 'cursor-grabbing' : 'cursor-grab'
              }`}
            >
              {/* Top-left Spec & Hover Pill */}
              <div className="absolute top-3 left-3 right-3 z-10 flex items-start pointer-events-none overflow-hidden">
                <div className="bg-slate-900/85 backdrop-blur border border-slate-700 rounded-md px-2.5 py-1 text-[11px] font-mono text-slate-200 shadow-sm whitespace-nowrap">
                  {tpl.code} · {dieline.bounds.width}×{dieline.bounds.height} mm
                  {hoveredPanel && (
                    <span className="ml-2 text-emerald-300 font-bold">
                      · [{hoveredPanel.label}: {hoveredPanel.w}×{hoveredPanel.h} mm]
                    </span>
                  )}
                </div>
              </div>

              <div className={`m-auto ${zoom2D === 1 ? 'w-full h-full flex items-center justify-center' : 'shrink-0'}`}>
                <svg
                  viewBox={`-22 -22 ${dieline.bounds.width + 44} ${dieline.bounds.height + 44}`}
                  preserveAspectRatio="xMidYMid meet"
                  style={
                    zoom2D === 1
                      ? { width: '100%', maxWidth: canvasMode === 'split' ? '100%' : '680px', height: '100%' }
                      : { width: `${Math.round(620 * zoom2D)}px`, height: 'auto' }
                  }
                  className="block select-none"
                >
                  {/* 1. Pacora-style glowing Bleed Silhouette around box panels */}
                  <g fill="none" stroke="#38bdf8" strokeWidth="4.2" strokeLinejoin="round" opacity="0.28">
                    {flatPanels.map((fp) => (
                      <polygon key={`bl-glow-${fp.id}`} points={fp.pointsStr} />
                    ))}
                  </g>
                  <g fill="none" stroke="#38bdf8" strokeWidth="1.2" strokeLinejoin="round" opacity="0.85">
                    {flatPanels.map((fp) => (
                      <polygon key={`bl-line-${fp.id}`} points={fp.pointsStr} />
                    ))}
                  </g>

                  {/* 2. Interactive Cream Paper Panels (hover highlights both 2D and 3D!) */}
                  {flatPanels.map((fp) => {
                    const isHover = hoveredPanelId === fp.id;
                    return (
                      <polygon
                        key={`fill-${fp.id}`}
                        points={fp.pointsStr}
                        fill={isHover ? '#fde8ea' : '#f7f5ef'}
                        stroke="none"
                        className="cursor-pointer transition-colors duration-100"
                        onClick={()=>{if(canvasMode==='split') pickPanel(fp.id);}}
                        onMouseEnter={() => setHoveredPanelId(fp.id)}
                        onMouseLeave={() => setHoveredPanelId((cur) => (cur === fp.id ? null : cur))}
                      />
                    );
                  })}

                  {/* 3. Artwork overlay clipped to dieline bounds */}
                  {artwork.url && (
                    <image
                      href={artwork.url}
                      x="0"
                      y="0"
                      width={dieline.bounds.width}
                      height={dieline.bounds.height}
                      preserveAspectRatio="none"
                      opacity="0.72"
                      className="pointer-events-none"
                    />
                  )}

                  {/* 4. Crease (Red Dashed) & Cut (Dark Ink / Blue) */}
                  {dieline.creaseSegments.map(([a, b], i) => (
                    <line
                      key={`cr-${i}`}
                      x1={a[0]}
                      y1={a[1]}
                      x2={b[0]}
                      y2={b[1]}
                      stroke="#dc2626"
                      strokeWidth="0.75"
                      strokeDasharray="3 2"
                      className="pointer-events-none"
                    />
                  ))}
                  {dieline.cutSegments.map(([a, b], i) => (
                    <line
                      key={`ct-${i}`}
                      x1={a[0]}
                      y1={a[1]}
                      x2={b[0]}
                      y2={b[1]}
                      stroke="#0f172a"
                      strokeWidth="0.95"
                      className="pointer-events-none"
                    />
                  ))}

                  {/* 5. Pacora-style Floating White Label Pills + Dimensions inside each panel */}
                  {showPanelLabels2D &&
                    flatPanels.map((fp) => {
                      if (fp.w < 12 || fp.h < 12) return null;
                      const isHover = hoveredPanelId === fp.id;
                      const isNarrowVertical = fp.w < 26 && fp.h > fp.w * 2.1;
                      const spanForPill = isNarrowVertical ? fp.h : fp.w;
                      const pillW = Math.min(spanForPill * 0.84, Math.max(20, fp.label.length * 2.9 + 7));
                      const pillH = isNarrowVertical ? Math.min(8.5, fp.w * 0.72) : 9.5;
                      const dimText = `${fp.w}×${fp.h}`;
                      const showDim = !isNarrowVertical && fp.w >= 26 && fp.h >= 24;
                      return (
                        <g
                          key={`lbl-${fp.id}`}
                          className="pointer-events-none"
                          transform={isNarrowVertical ? `rotate(-90 ${fp.cx} ${fp.cy})` : undefined}
                        >
                          <rect
                            x={fp.cx - pillW / 2}
                            y={fp.cy - (showDim ? 6.5 : pillH / 2)}
                            width={pillW}
                            height={pillH}
                            rx="3.2"
                            fill={isHover ? '#087F5B' : '#ffffff'}
                            fillOpacity="0.94"
                            stroke={isHover ? '#064E3B' : '#cbd5e1'}
                            strokeWidth="0.45"
                          />
                          <text
                            x={fp.cx}
                            y={fp.cy - (showDim ? 1.8 : -0.2)}
                            textAnchor="middle"
                            dominantBaseline="middle"
                            fill={isHover ? '#ffffff' : '#1e293b'}
                            fontSize={isNarrowVertical ? '3.5' : '4.2'}
                            fontWeight="700"
                            fontFamily="Inter, sans-serif"
                          >
                            {fp.label}
                          </text>
                          {showDim && (
                            <g>
                              <rect
                                x={fp.cx - 15}
                                y={fp.cy + 4.2}
                                width="30"
                                height="7.5"
                                rx="3"
                                fill="#ffffff"
                                fillOpacity="0.92"
                                stroke="#93c5fd"
                                strokeWidth="0.45"
                              />
                              <text
                                x={fp.cx}
                                y={fp.cy + 8.1}
                                textAnchor="middle"
                                dominantBaseline="middle"
                                fill="#2563eb"
                                fontSize="3.8"
                                fontWeight="700"
                                fontFamily="monospace"
                              >
                                {dimText}
                              </text>
                            </g>
                          )}
                        </g>
                      );
                    })}

                  {/* 6. Outer Overall Dimensions */}
                  <line x1="0" y1="-10" x2={dieline.bounds.width} y2="-10" stroke="#94a3b8" strokeWidth="0.55" />
                  <text
                    x={dieline.bounds.width / 2}
                    y="-13.5"
                    textAnchor="middle"
                    fill="#e2e8f0"
                    fontSize="5.8"
                    fontFamily="monospace"
                    fontWeight="bold"
                  >
                    {dieline.bounds.width} mm
                  </text>

                  <line x1="-10" y1="0" x2="-10" y2={dieline.bounds.height} stroke="#94a3b8" strokeWidth="0.55" />
                  <text
                    x="-13.5"
                    y={dieline.bounds.height / 2}
                    textAnchor="middle"
                    fill="#e2e8f0"
                    fontSize="5.8"
                    fontFamily="monospace"
                    fontWeight="bold"
                    transform={`rotate(-90 -13.5 ${dieline.bounds.height / 2})`}
                  >
                    {dieline.bounds.height} mm
                  </text>
                </svg>
              </div>

              {/* Floating Bottom-Left Legend Pill */}
              <div className="absolute bottom-3 left-3 bg-slate-900/90 backdrop-blur border border-slate-700 rounded-full px-3.5 py-1.5 flex items-center gap-3 text-[11px] font-semibold text-slate-200 shadow-sm">
                <span className="flex items-center gap-1.5">
                  <span className="w-3.5 h-0.5 bg-sky-400 inline-block" /> Tràn lề (Bleed)
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="w-3.5 h-0.5 bg-white inline-block" /> Đường cắt (Cut)
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="w-3.5 h-0.5 border-t border-dashed border-red-400 inline-block" /> Đường cấn (Crease)
                </span>
              </div>
            </div>
          )}

          {(canvasMode === '3d' || canvasMode === 'split') && (
            <section aria-label="Mô phỏng hộp" className={`@container flex min-w-0 min-h-0 flex-col bg-[#eef2f0] text-xs text-slate-700 ${expanded3D ? 'fixed inset-0 z-[200]' : 'relative'}`}>
              <div className="flex flex-wrap items-center gap-1 @[560px]:gap-2 bg-white px-2 py-2 border-b border-slate-200 z-20">
                <div role="group" aria-label="Chế độ xem hộp" className="inline-flex gap-0.5 bg-slate-100 p-0.5 rounded-lg">
                  {[[false,'Thành phẩm','cube'],[true,'Kỹ thuật','layers']].map(([value,label,icon])=>
                    <button key={label} title={label} aria-label={label} aria-pressed={technical===value}
                      className="flex gap-1.5 items-center cursor-pointer font-semibold text-slate-500 px-2 h-7 rounded-md aria-pressed:bg-white aria-pressed:shadow-sm aria-pressed:text-emerald-800"
                      onClick={()=>{setTechnical(value);setDisplayOpen(false);}}>
                      <PkIcon name={icon} className="size-4"/><span className="hidden @[660px]:inline">{label}</span>
                    </button>)}
                </div>
                <div className="flex items-center gap-1 rounded-lg border border-slate-200 pl-2 text-slate-800">
                  <select aria-label="Góc nhìn" className="bg-white rounded-lg py-1.5 pr-1 font-semibold cursor-pointer"
                    value={cameraPreset} onChange={e=>chooseView(e.target.value)}>
                    <option value="free" disabled>Tự do</option>
                    {Object.entries({iso:'Phối cảnh',front:'Mặt trước',back:'Mặt sau',left:'Bên trái',right:'Bên phải',top:'Nhìn từ trên',bottom:'Nhìn từ dưới'}).map(([k,label])=>
                      <option key={k} value={k}>{label}</option>)}
                  </select>
                </div>
                <button aria-pressed={autoRotate} title="Tự xoay" aria-label="Tự xoay"
                  className="flex items-center gap-1.5 px-2 py-2 hover:bg-slate-100 aria-pressed:bg-emerald-50 aria-pressed:text-emerald-800 rounded-lg cursor-pointer"
                  onClick={()=>{setAutoRotate(v=>!v);setCameraPreset('free');}}>
                  <svg width="17" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M9 17c-4-.5-7-2.5-7-5 0-3 4.5-5 10-5s10 2 10 5c0 2.5-3 4.5-7 5m2-3-3 3 3 3M12 2v10"/></svg>
                  <span className="hidden @[610px]:inline">Tự xoay</span>
                </button>
                {technical && <button type="button" aria-pressed={xray} title="Nhìn xuyên hộp để kiểm tra tai gài và tai gấp"
                  onClick={()=>setXray(v=>!v)}
                  className="cursor-pointer whitespace-nowrap rounded-lg border border-slate-200 px-2 py-1.5 hover:bg-slate-100 aria-pressed:border-emerald-700 aria-pressed:bg-emerald-700 aria-pressed:text-white">X-Ray</button>}
                {technical && <div ref={displayRef} className="relative">
                  <button aria-expanded={displayOpen} aria-label="Hiển thị" title="Hiển thị" onClick={()=>setDisplayOpen(v=>!v)}
                    className="flex items-center gap-1.5 px-2 py-2 rounded-lg hover:bg-slate-100 aria-expanded:bg-slate-100 cursor-pointer">
                    <PkIcon name="sliders"/><span className="hidden @[760px]:inline">Hiển thị</span><PkIcon name="chevronDown" className="size-3"/>
                  </button>
                  {displayOpen && <div className="absolute top-full mt-1 right-0 w-44 bg-white rounded-xl border border-slate-200 p-1.5 shadow-xl">
                    {[['Nét bế và nếp gấp',showEdges3D,setShowEdges3D],['Tên mặt hộp',showLabels3D,setShowLabels3D],['Lưới nền',showGrid,setShowGrid]].map(([label,value,set])=>
                      <label key={label} className="flex items-center gap-2 rounded-lg hover:bg-slate-50 p-2.5 cursor-pointer">
                        <input type="checkbox" className="accent-emerald-700" checked={value} onChange={e=>set(e.target.checked)}/>{label}
                      </label>)}
                  </div>}
                </div>}
                <button title="Kiểm tra va chạm tai gấp" aria-label="Kiểm tra va chạm" onClick={scan}
                  className="flex gap-1 items-center rounded-lg p-2 hover:bg-amber-50 cursor-pointer text-slate-700">
                  <svg width="16" height="16" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.7" fill="none"><path d="M12 3 2 21h20Z" strokeLinejoin="round"/><path d="M12 9v5m0 2v2"/></svg>
                  <span className="hidden @[840px]:inline">Va chạm</span>
                </button>
                <div className="ml-auto flex items-center gap-1">
                  <select title="Độ dài cạnh lớn của ảnh" aria-label="Độ phân giải PNG" value={pngSize} onChange={e=>setPngSize(+e.target.value)}
                    className="rounded-lg border border-slate-200 bg-white py-1.5 pl-1 text-xs">
                    <option value="2048">2K</option><option value="4096">4K</option>
                  </select>
                  <button disabled={blocked} onClick={handleCapturePng3D} title="Tải ảnh PNG nền trong suốt" className="flex items-center gap-1.5 rounded-lg text-emerald-800 bg-emerald-50 font-semibold px-2 py-2 hover:bg-emerald-100 cursor-pointer">
                    <PkIcon name="download" className="hidden @[510px]:inline size-4"/>PNG
                  </button>
                  <button disabled={blocked} onClick={handleExportGlb} title="Tải mô hình GLB" className="px-2 py-2 bg-slate-100 rounded-lg font-semibold hover:bg-slate-200 cursor-pointer">{savingGlb?'…':'GLB'}</button>
                  <button aria-label={expanded3D?'Thu nhỏ':'Mở rộng 3D'} title={expanded3D?'Thu nhỏ (Esc)':'Mở rộng 3D'} onClick={()=>setExpanded3D(v=>!v)} className="rounded-lg p-2 hover:bg-slate-100 cursor-pointer">
                    <PkIcon name={expanded3D?'close':'maximize'}/>
                  </button>
                </div>
              </div>
              <div className="relative flex-1 min-h-0 overflow-hidden" style={{background:technical?'#f0f4f6':'radial-gradient(ellipse at 45% 36%, #ffffff 0%, #eef2f6 55%, #d8e0e8 100%)'}}>
                <ViewCube cubeRef={cubeRef} choose={chooseView}/>
                {selected && <FaceEditor panel={selected} panels={flatPanels} value={layers[selected.id] || {}}
                  patch={patchLayer} upload={uploadFace} select={pickPanel} close={()=>setSelectedId(null)}/>}
                {report && <CollisionReport report={report} panels={flatPanels} jump={jumpHit} close={closeReport}/>}
                {(artwork.busy || textureState==='loading' || savingPng) && <span className="absolute z-10 bottom-10 left-3 bg-white rounded-lg p-2">{savingPng?'Đang xuất PNG…':'Đang cập nhật thiết kế…'}</span>}
                {(artwork.error || textureState==='error') && <span role="alert" className="absolute bottom-10 left-2 bg-rose-50 text-rose-800 p-2 z-20">{artwork.error || 'Ảnh không tải được. Hãy thay ảnh.'}</span>}
                {exportError && <button role="alert" className="absolute bottom-12 left-3 z-30 rounded-lg bg-rose-50 text-rose-800 border px-3 py-2" onClick={()=>setExportError('')}>{exportError} ×</button>}
                <div className="absolute z-10 top-3 left-3 right-28 pointer-events-none flex flex-wrap items-start justify-between gap-1 text-[11px]">
                  <div className="bg-white/90 px-3 py-1.5 rounded-lg shadow-xs border border-slate-200 tabular-nums">
                    {hoveredPanel ? <strong className="text-emerald-800">{hoveredPanel.label} · {hoveredPanel.w} × {hoveredPanel.h} mm</strong> :
                      <>Phủ bì <strong>{dieline.params.outer.L} × {dieline.params.outer.W} × {dieline.params.outer.H} mm</strong></>}
                  </div>
                  <span className="hidden @[640px]:block py-1.5 text-slate-600">
                    Lọt lòng {dieline.params.inner.L} × {dieline.params.inner.W} × {dieline.params.inner.H} mm · Dày {dieline.params.thickness} mm
                  </span>
                </div>
                <React.Suspense fallback={<div className="flex items-center justify-center h-full text-xs text-slate-500">Đang tải mô hình 3D...</div>}>
                <Box3DViewer
                  ref={box3DRef}
                  dieline={dieline}
                  foldProgress={foldProgress}
                  materialKey={materialKey}
                  finishMode={finishMode}
                  artworkDataUrl={artwork.url}
                  layers={layers} cubeRef={cubeRef} onPick={pickPanel}
                  warningIds={warningIds} onTextureState={setTextureState}
                  innerArtworkDataUrl={innerArtworkDataUrl}
                  cameraPreset={cameraPreset}
                  viewRevision={viewRevision}
                  showGrid={technical && showGrid}
                  onOrbit={()=>{setAutoRotate(false);setCameraPreset('free');}}
                  autoRotate={autoRotate}
                  xray={technical && xray}
                  showEdges={technical && showEdges3D}
                  showLabels3D={technical && showLabels3D}
                  hoveredPanelId={technical || canvasMode==='split' ? hoveredPanelId : null}
                  onHoverPanel={setHoveredPanelId}
                />
              </React.Suspense>

                <div role="group" aria-label="Thu phóng 3D" className="absolute right-2 top-1/2 -translate-y-1/2 flex flex-col bg-white/95 rounded-xl shadow-sm border border-slate-200 p-0.5">
                  {[['Phóng to 3D','zoomIn',1.2],['Vừa khung','focus',0],['Thu nhỏ 3D','zoomOut',1/1.2]].map(([label,icon,factor])=>
                    <button key={label} title={label} aria-label={label}
                      className="grid place-items-center size-8 rounded-lg hover:bg-emerald-50 hover:text-emerald-800 cursor-pointer"
                      onClick={()=>factor ? box3DRef.current?.zoom(factor) : box3DRef.current?.fit()}>
                      <PkIcon name={icon}/>
                    </button>)}
                </div>
                {technical && xray && <div className="absolute left-3 bottom-3 pointer-events-none flex gap-3 text-[11px] bg-white/95 border border-slate-200 rounded-lg px-2.5 py-1.5">
                  {['ste','rte'].includes(tpl.id) && <span className="flex items-center gap-1"><i className="size-2.5 rounded-sm bg-[#009879]"/>Tai gài</span>}
                  <span className="flex items-center gap-1"><i className="size-2.5 rounded-sm bg-[#4496e8]"/>Tai gấp / mép dán</span>
                </div>}
                {technical && !xray && showEdges3D && <div className="absolute left-3 bottom-3 pointer-events-none flex gap-3 text-[11px] bg-white/90 border border-slate-200 rounded-lg px-2.5 py-1.5">
                  <span className="flex items-center gap-1"><i className="w-3 border-t-2 border-blue-600"/>Viền mặt</span>
                  <span className="flex items-center gap-1"><i className="w-3 border-t-2 border-red-600"/>Nếp gấp</span>
                </div>}
                <span className={`pointer-events-none absolute bottom-3 right-3 rounded-lg px-2.5 py-1.5 text-[11px] text-slate-600 ${technical && (showEdges3D || xray) ? 'hidden @[600px]:block' : ''}`}>
                  Bấm mặt để chỉnh ảnh · Kéo xoay · Cuộn thu phóng
                </span>
              </div>
              <div className="flex items-center justify-center gap-1 @[420px]:gap-2 px-2 @[420px]:px-3 py-2.5 bg-white border-t border-slate-200 font-semibold whitespace-nowrap">
                <button aria-label={isAnimating?"Dừng":"Chạy"} title={isAnimating?"Dừng":"Chạy"} onClick={()=>{if (isAnimating) foldTo(liveFold.current); else {closeReport();box3DRef.current?.fit();setIsAnimating(true);}}}
                  className="bg-[#087F5B] text-white rounded-lg px-3 py-2 flex items-center gap-2 cursor-pointer hover:bg-[#06694b]">
                  <svg viewBox="0 0 16 16" width="13" height="13" fill="currentColor"><path d={isAnimating?'M3 2h4v12H3zM9 2h4v12H9z':'M3 1v14l11-7z'}/></svg>
                  <span className="hidden @[460px]:inline">{isAnimating?'Dừng':'Chạy'}</span>
                </button>
                <button className="cursor-pointer px-1.5 py-1.5 text-slate-500 hover:text-emerald-800 aria-pressed:text-emerald-800" onClick={()=>{chooseView('top');foldTo(0);}} aria-pressed={foldProgress===0}>Trải phẳng</button>
                <input aria-label="Độ gập" aria-valuetext={Math.round(foldProgress*100)+'%'} type="range" min="0" max="1" step="0.01" value={foldProgress}
                  onChange={e=>foldTo(Number(e.target.value))} className="min-w-8 flex-1 max-w-80 accent-[#087F5B] cursor-pointer"/>
                <button className="cursor-pointer px-1.5 py-1.5 text-slate-500 hover:text-emerald-800 aria-pressed:text-emerald-800" aria-pressed={foldProgress===1} onClick={()=>{chooseView('iso');foldTo(1);}}>Gập kín</button>
                <output className="tabular-nums text-emerald-800 rounded-md bg-emerald-50 py-1.5 w-12 text-center">{Math.round(foldProgress*100)}%</output>
              </div>
            </section>
          )}

          {canvasMode === 'impose' && (
            <div className="flex flex-col min-h-[520px] bg-[#fafbf9]">
              {/* Impose Controls Bar */}
              <div className="px-4 py-2.5 bg-white border-b border-slate-200 flex flex-wrap items-center gap-3 text-xs">
                <div className="flex items-center gap-1.5">
                  <span className="text-slate-500 font-semibold">Khổ tờ in:</span>
                  <select
                    value={imposePaperKey}
                    onChange={(e) => setImposePaperKey(e.target.value)}
                    className="bg-white border border-slate-200 rounded-lg px-2 py-1 text-xs font-semibold text-slate-800"
                  >
                    <option value="K65x86">Offset K65 × 86 cm</option>
                    <option value="K79x109">Offset K79 × 109 cm</option>
                    <option value="A2">A2 (420 × 594 mm)</option>
                    <option value="SRA3">SRA3 (320 × 450 mm)</option>
                    <option value="A3">A3 (297 × 420 mm)</option>
                  </select>
                </div>
                <div className="flex items-center gap-1">
                  <span className="text-slate-500">Hở (mm):</span>
                  <input
                    type="number"
                    min="0"
                    value={imposeGapMm}
                    onChange={(e) => setImposeGapMm(Math.max(0, parseFloat(e.target.value) || 0))}
                    className="w-14 bg-white border border-slate-200 rounded-lg px-2 py-1 text-xs font-mono"
                  />
                </div>
                <div className="flex items-center gap-1">
                  <span className="text-slate-500">Lề (mm):</span>
                  <input
                    type="number"
                    min="0"
                    value={imposeMarginMm}
                    onChange={(e) => setImposeMarginMm(Math.max(0, parseFloat(e.target.value) || 0))}
                    className="w-14 bg-white border border-slate-200 rounded-lg px-2 py-1 text-xs font-mono"
                  />
                </div>
                <label className="flex items-center gap-1.5 text-slate-700 cursor-pointer">
                  <input type="checkbox" className="accent-[#087F5B]" checked={imposeDutchCut} onChange={(e) => setImposeDutchCut(e.target.checked)} />
                  Trộn 0°+90°
                </label>
                <label className="flex items-center gap-1.5 text-slate-700 cursor-pointer">
                  <input type="checkbox" className="accent-[#087F5B]" checked={imposeFlip180} onChange={(e) => setImposeFlip180(e.target.checked)} />
                  Đối đầu 180°
                </label>
                <span className="ml-auto px-2.5 py-1 rounded-full bg-[#E6F4EF] text-[#087F5B] font-mono font-bold">
                  {dielineSheetPlan.count} khuôn/tờ · {dielineSheetPlan.utilPct}%
                </span>
              </div>

              {/* Imposed Sheet SVG Preview */}
              <div
                ref={panSheet.ref}
                onMouseDown={panSheet.onMouseDown}
                onWheel={(e) => {
                  e.preventDefault();
                  const delta = e.deltaY < 0 ? 0.15 : -0.15;
                  setZoom2D((z) => Math.round(Math.min(4.0, Math.max(0.4, z + delta)) * 100) / 100);
                }}
                title="Kéo chuột trái để di chuyển · Cuộn chuột để Phóng to / Thu nhỏ sơ đồ bình khuôn"
                className={`flex-1 flex p-6 overflow-auto max-h-[520px] select-none ${
                  panSheet.isPanning ? 'cursor-grabbing' : 'cursor-grab'
                }`}
                style={{
                  backgroundImage:
                    'linear-gradient(to right, #eef2f1 1px, transparent 1px), linear-gradient(to bottom, #eef2f1 1px, transparent 1px)',
                  backgroundSize: '24px 24px',
                }}
              >
                <div className="m-auto shrink-0">
                  <svg
                    viewBox={`-12 -12 ${dielineSheetPlan.sheetDim.width + 24} ${dielineSheetPlan.sheetDim.height + 24}`}
                    style={{ width: `${Math.round(620 * zoom2D)}px`, height: 'auto' }}
                    className="block drop-shadow-md"
                  >
                    {/* Physical Sheet */}
                    <rect
                      x="0"
                      y="0"
                      width={dielineSheetPlan.sheetDim.width}
                      height={dielineSheetPlan.sheetDim.height}
                      fill="#ffffff"
                      stroke="#64748b"
                      strokeWidth="1.2"
                    />
                    {/* Printable Margin Box */}
                    <rect
                      x={imposeMarginMm}
                      y={imposeMarginMm}
                      width={Math.max(0, dielineSheetPlan.sheetDim.width - imposeMarginMm * 2)}
                      height={Math.max(0, dielineSheetPlan.sheetDim.height - imposeMarginMm * 2)}
                      fill="none"
                      stroke="#94a3b8"
                      strokeWidth="0.6"
                      strokeDasharray="4 3"
                    />
                    {/* Each placed dieline */}
                    {dielineSheetPlan.placements.map((p, idx) => {
                      const bw = dieline.bounds.width;
                      const bh = dieline.bounds.height;
                      const transform =
                        p.rotate === 90
                          ? `translate(${p.x + bh}, ${p.y}) rotate(90)`
                          : p.rotate === 180
                          ? `translate(${p.x + bw}, ${p.y + bh}) rotate(180)`
                          : p.rotate === 270
                          ? `translate(${p.x}, ${p.y + bw}) rotate(270)`
                          : `translate(${p.x}, ${p.y})`;
                      return (
                        <g key={idx} transform={transform}>
                          {dieline.creaseSegments.map(([a, b], i) => (
                            <line
                              key={`cr-${i}`}
                              x1={a[0]}
                              y1={a[1]}
                              x2={b[0]}
                              y2={b[1]}
                              stroke="#dc2626"
                              strokeWidth="0.8"
                              strokeDasharray="3 2"
                            />
                          ))}
                          {dieline.cutSegments.map(([a, b], i) => (
                            <line key={`ct-${i}`} x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} stroke="#1d4ed8" strokeWidth="1" />
                          ))}
                        </g>
                      );
                    })}
                  </svg>
                </div>
              </div>
            </div>
          )}
        </div>
      </main>

      {/* 2. MIDDLE-RIGHT SETTINGS & SUMMARY SIDEBAR (CSS-hidden on collapse/Focus to preserve scroll & state) */}
      <aside
        className={`${
          settingsCollapsed || isFocusMode
            ? 'hidden'
            : 'w-[288px] xl:w-[320px] flex'
        } pk-panel-transition bg-white border-l border-[#E2E8F0] flex-col overflow-hidden h-full shrink-0`}
      >
        <div className="flex-1 min-h-0 overflow-y-auto p-3.5 flex flex-col gap-3.5">
          {/* Penpot Inspector Header + Independent Collapse */}
          <div className="flex items-center justify-between gap-2 border-b border-[#E2E8F0] pb-2">
            <div className="flex items-center gap-2 min-w-0">
              <span className="w-6 h-6 rounded-md bg-[#DDF5EC] text-[#087F5B] flex items-center justify-center shrink-0">
                <PkIcon name="box" className="w-3.5 h-3.5" />
              </span>
              <div className="min-w-0">
                <div className="text-[11.5px] font-extrabold text-[#17212F] uppercase truncate">KHUÔN BẾ 2D &amp; 3D</div>
                <div className="text-[10px] text-[#64748B] truncate">Thiết kế &amp; gập mô phỏng hộp</div>
              </div>
            </div>
            {typeof onToggleSettings === 'function' && (
              <button
                type="button"
                onClick={onToggleSettings}
                title="Thu gọn bảng thông số (»)"
                className="w-7 h-7 rounded-md bg-[#F8FAFC] hover:bg-[#DDF5EC] border border-[#E2E8F0] hover:border-[#087F5B]/40 text-[#64748B] hover:text-[#087F5B] flex items-center justify-center cursor-pointer transition-colors shrink-0"
              >
                <PkIcon name="chevronsRight" className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
          {/* Selected Template Card */}
          <div className="rounded-xl border border-slate-200 bg-[#FAFBF9] p-3">
            <div className="flex items-center justify-between mb-1">
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">MẪU ĐANG CHỌN</span>
              <span className="px-1.5 py-0.5 rounded bg-[#E6F4EF] text-[#087F5B] text-[10px] font-mono font-bold">
                {tpl.code}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <div>
                <div className="text-sm font-bold text-slate-800">{tpl.shortName}</div>
                <div className="text-[11px] text-slate-500 mt-0.5 line-clamp-1">{tpl.name}</div>
              </div>
              <button
                onClick={onOpenLibrary}
                className="px-2.5 py-1 rounded-lg bg-white border border-slate-200 hover:border-[#087F5B] text-xs font-semibold text-[#087F5B] cursor-pointer shrink-0"
              >
                Đổi
              </button>
            </div>
            <select
              value={templateId}
              onChange={(e) => onChangeTemplate(e.target.value)}
              className="mt-2 w-full bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs text-slate-700"
            >
              {Object.values(DIELINE_TEMPLATES).map((t) => (
                <option key={t.id} value={t.id}>
                  {t.shortName} ({t.code})
                </option>
              ))}
            </select>
            {ecmaTransferNotice && (
              <div className="mt-2 rounded-lg border border-sky-200 bg-sky-50 px-2.5 py-1.5 text-[10px] text-sky-900 flex flex-col gap-1">
                <span>{ecmaTransferNotice.notice}</span>
                {ecmaTransferNotice.undoSnapshot && (
                  <button
                    type="button"
                    onClick={() => {
                      const snap = ecmaTransferNotice.undoSnapshot;
                      pendingRestoreParamsRef.current = snap.params;
                      onChangeTemplate(snap.templateId);
                    }}
                    className="self-start font-semibold text-[#087F5B] hover:underline cursor-pointer"
                  >
                    ↩ Quay lại mẫu trước ({DIELINE_TEMPLATES[ecmaTransferNotice.undoSnapshot.templateId]?.shortName || ecmaTransferNotice.undoSnapshot.templateId})
                  </button>
                )}
              </div>
            )}
            {boxValidation.issues.length > 0 && (
              <div className="mt-2 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-[10px] text-amber-900 space-y-0.5">
                {boxValidation.issues.map((iss, idx) => (
                  <div key={idx}>⚠️ {iss.message}</div>
                ))}
              </div>
            )}
          </div>

          {/* Dimensions */}
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-slate-800">Kích thước (mm)</span>
              <div className="flex gap-1 bg-slate-100 p-0.5 rounded-lg text-[10px] font-semibold">
                {[
                  ['production', 'SX'],
                  ['inner', 'Lọt lòng'],
                  ['outer', 'Phủ bì'],
                ].map(([k, label]) => (
                  <button
                    key={k}
                    onClick={() => setDimensionMode(k)}
                    className={`px-2 py-0.5 rounded cursor-pointer ${
                      dimensionMode === k ? 'bg-white text-[#087F5B] shadow-xs font-bold' : 'text-slate-500'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
            <div className="grid grid-cols-3 gap-2">
              {[
                ['Dài (L)', 'L'],
                ['Rộng (W)', 'W'],
                ['Cao (H)', 'H'],
              ].map(([label, key]) => (
                <div key={key} className="flex flex-col gap-0.5">
                  <label className="text-[10px] text-slate-500">{label}</label>
                  <input
                    type="number"
                    min="10"
                    value={params[key]}
                    onChange={(e) => updateParam(key, e.target.value)}
                    className="bg-white border border-slate-200 focus:border-[#087F5B] rounded-lg px-2 py-1 text-xs font-mono font-semibold"
                  />
                </div>
              ))}
            </div>
          </div>

          {/* Paper & Caliper */}
          <div className="flex flex-col gap-2 pt-2 border-t border-slate-100">
            <span className="text-xs font-bold text-slate-800">Loại giấy &amp; Thông số kỹ thuật</span>
            <select
              value={materialKey}
              onChange={(e) => setMaterialKey(e.target.value)}
              className="bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs text-slate-800"
            >
              {Object.entries(PAPER_MATERIALS).map(([k, m]) => (
                <option key={k} value={k}>
                  {m.name}
                </option>
              ))}
            </select>
            <select
              aria-label="Gia công toàn hộp" value={finishMode}
              onChange={(e) => setFinishMode(e.target.value)}
              className="bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs text-slate-800"
              title="Hiệu ứng gia công bề mặt 3D (Cán mờ / Cán bóng / Ép kim)"
            >
              {Object.entries(FINISH_MODES).map(([k, fm]) => (
                <option key={k} value={k}>
                  Gia công 3D: {fm.name}
                </option>
              ))}
            </select>
            <div className="grid grid-cols-3 gap-2">
              <div className="flex flex-col gap-0.5">
                <label className="text-[10px] text-slate-500">Độ dày (mm)</label>
                <input
                  type="number"
                  min="0.1"
                  max="10"
                  step="0.01"
                  value={params.thickness}
                  onChange={(e) => updateParam('thickness', e.target.value)}
                  className="bg-white border border-slate-200 rounded-lg px-2 py-1 text-xs font-mono"
                />
              </div>
              <div className="flex flex-col gap-0.5">
                <label className="text-[10px] text-slate-500">Mép dán</label>
                <input
                  type="number"
                  min="8"
                  value={params.glueTab}
                  onChange={(e) => updateParam('glueTab', e.target.value)}
                  className="bg-white border border-slate-200 rounded-lg px-2 py-1 text-xs font-mono"
                />
              </div>
              <div className="flex flex-col gap-0.5">
                <label className="text-[10px] text-slate-500">Tai gài</label>
                <input
                  type="number"
                  min="0"
                  disabled={templateId === 'tray' || templateId === 'sleeve' || templateId === 'bag'}
                  value={params.tuckFlap}
                  onChange={(e) => updateParam('tuckFlap', e.target.value)}
                  className="bg-white border border-slate-200 rounded-lg px-2 py-1 text-xs font-mono disabled:bg-slate-50 disabled:text-slate-400"
                />
              </div>
            </div>
          </div>

          {/* Artwork Upload (Outer + Inner 2-sided 3D) */}
          <div className="flex flex-col gap-1.5 pt-2 border-t border-slate-100">
            <span className="text-xs font-bold text-slate-800">Ốp thiết kế lên hộp (Ngoài &amp; Trong)</span>
            <div className="flex items-center gap-1.5">
              <label className="flex-1 text-center py-1.5 px-2.5 rounded-lg border border-dashed border-slate-300 hover:border-[#087F5B] bg-[#FAFBF9] text-[11px] font-medium text-slate-700 cursor-pointer truncate">
                {artworkName ? `Ngoài: ${artworkName}` : '+ Mặt ngoài (PNG / PDF)'}
                <input
                  type="file"
                  accept="image/*,.pdf"
                  className="hidden"
                  onChange={(e) => handleArtworkUpload(e.target.files[0], 'outer')}
                />
              </label>
              {artworkDataUrl && (
                <button
                  onClick={() => {
                    setArtworkDataUrl(null);
                    setArtworkName('');
                  }}
                  className="px-2 py-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-[11px] font-semibold text-rose-600 cursor-pointer"
                >
                  Xóa
                </button>
              )}
            </div>
            <div className="flex items-center gap-1.5">
              <label className="flex-1 text-center py-1.5 px-2.5 rounded-lg border border-dashed border-slate-300 hover:border-[#087F5B] bg-[#FAFBF9] text-[11px] font-medium text-slate-700 cursor-pointer truncate">
                {innerArtworkName ? `Trong: ${innerArtworkName}` : '+ Mặt trong hộp (Tùy chọn)'}
                <input
                  type="file"
                  accept="image/*,.pdf"
                  className="hidden"
                  onChange={(e) => handleArtworkUpload(e.target.files[0], 'inner')}
                />
              </label>
              {innerArtworkDataUrl && (
                <button
                  onClick={() => {
                    setInnerArtworkDataUrl(null);
                    setInnerArtworkName('');
                  }}
                  className="px-2 py-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-[11px] font-semibold text-rose-600 cursor-pointer"
                >
                  Xóa
                </button>
              )}
            </div>
          </div>

          {(canvasMode==='3d' || canvasMode==='split') && <button onClick={()=>pickPanel(hoveredPanelId || flatPanels[0].id)}
            className="border border-emerald-200 bg-emerald-50 text-emerald-800 rounded-lg py-2 font-semibold cursor-pointer text-xs">
            Chỉnh thiết kế từng mặt
          </button>}
          {/* Live Summary */}
          <div className="divide-y divide-slate-100 text-xs pt-2 border-t border-slate-100">
            <div className="py-1.5 flex justify-between gap-2">
              <span className="text-slate-500">Khổ phôi trải</span>
              <span className="font-mono font-bold text-slate-800">
                {dieline.bounds.width} × {dieline.bounds.height} mm
              </span>
            </div>
            <div className="py-1.5 flex justify-between gap-2">
              <span className="text-slate-500">Xếp tờ ({sheetStats.sheetLabel})</span>
              <span className="font-mono font-bold text-[#087F5B]">{sheetStats.count} khuôn/tờ</span>
            </div>
            <div className="py-1.5 flex justify-between gap-2">
              <span className="text-slate-500">Hao phí tờ</span>
              <span className="font-mono font-semibold text-amber-600">{sheetStats.wastePct}%</span>
            </div>
          </div>
        </div>

        <div className="shrink-0 bg-white flex flex-col gap-2 px-3.5 py-2.5 border-t border-slate-200 shadow-[0_-4px_12px_rgba(15,23,42,0.05)]">
          <button
            onClick={handleExportPdf}
            disabled={exporting || artwork.busy || !!artwork.error}
            className="w-full py-2.5 rounded-xl bg-[#087F5B] hover:bg-[#0f5440] text-white text-xs font-bold shadow-xs transition-colors cursor-pointer"
          >
            {exporting
              ? 'Đang xuất PDF...'
              : canvasMode === 'impose'
              ? '📐 Xuất PDF Tờ Bình Khuôn 1:1'
              : '📐 Xuất Khuôn Bế PDF 1:1'}
          </button>
          <button
            onClick={handleExportSvg}
            className="w-full py-2 rounded-xl bg-[#E6F4EF] hover:bg-[#d5ece4] text-[#087F5B] text-xs font-bold transition-colors cursor-pointer"
          >
            🧩 Xuất SVG Vector (AI / Corel)
          </button>
        </div>
      </aside>
    </div>
  );
}
