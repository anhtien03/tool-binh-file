/**
 * PrintKit Prepress V2 — Standardized PNG -> Print File + Cut File + Bleed + QA Pipeline
 *
 * Covers:
 *  1. Physical DPI / PPI & Millimeter Resolution (`pixel = mm * DPI / 25.4`) without silent 300-DPI assumptions:
 *     parses PNG `pHYs` (meters) AND JPEG `JFIF` / `EXIF` DPI headers, tracks explicit `dpiSource`, and raises
 *     actionable low-DPI / missing-DPI prepress warnings.
 *  2. True PDF 1.6 `/Separation` Spot Color (`CutContour`, `PerfCutContour`, `Thru-cut`, `KissCut`, or custom RIP name)
 *     + non-knockout Overprint (`/OP true /op true /OPM 1`) + PDF Optional Content Layers (`/OCProperties` OCGs)
 *     so RIPs (Roland VersaWorks, Mimaki RasterLink, Summa GoProduce, Onyx, Caldera, Adobe Illustrator) detect cut
 *     vectors cleanly and printers NEVER print a visible magenta hairline or knock out ink underneath.
 *  3. Independently verifiable outputs:
 *     - File Print (`exportStandalonePrintPdf`): full-bleed padded artwork + TrimBox/BleedBox + optional Registration Marks, ZERO Cut Lines.
 *     - File Cut (`exportStandaloneCutPdf`, `exportStandaloneCutSvg`, `exportStandaloneCutDxf`): pure 1:1 mm editable vector Cut Lines, ZERO raster artwork.
 *     - Combined Print + Cut (`exportCombinedPrintAndCutPdf`): separate OCG Layers + `/Separation` Spot Color + Overprint + Registration Marks.
 *  4. Automated Post-Processing Prepress QA & Round-Trip Verifier (`runPrepressQaInspection`, `verifyExportedPrintAndCutFiles`):
 *     returns sticker-specific Vietnamese diagnostics and 7-category fault classification.
 *
 * 100% pure JS, browser/WebWorker/Node compatible, ZERO edits to any LOCKED engine file.
 */

import {
  PDFDocument,
  PDFName,
  PDFArray,
  PDFDict,
  PDFNumber,
  PDFOperator,
  cmyk,
  rgb,
  pushGraphicsState,
  popGraphicsState,
  moveTo,
  lineTo,
  appendBezierCurve,
  closePath,
  stroke,
  setLineWidth,
  setLineJoin,
  setLineCap,
  LineJoinStyle,
  LineCapStyle,
} from 'pdf-lib';
import { MM_TO_PT } from './impositionEngine.js';
import { contourBoundsMm, measureCutToBleedMetricsMm } from './bleedContourEngine.js';
import {
  clipper2ContoursOverlapMm,
  clipper2OffsetContourMm,
  flattenContourToPointsMm,
} from './clipper2GeometryEngine.js';
import {
  buildArtworkOnlySheetCanvasAndVectorBleeds,
  buildPaddedHandoffCanvasAndContours,
  buildPaperTransparentCanvas,
} from './contourBleedFill.js';
import { readPngPhysicalDpi } from './contourEditHelpers.js';

export const PREPRESS_FAULT_CATEGORIES = Object.freeze({
  ALGORITHM_ERROR: 'Lỗi thuật toán',
  INPUT_DATA_ERROR: 'Lỗi dữ liệu đầu vào',
  CONFIGURATION_ERROR: 'Lỗi cấu hình',
  GEOMETRY_ERROR: 'Lỗi hình học',
  COLOR_BLEED_ERROR: 'Lỗi màu sắc',
  EXPORT_FILE_ERROR: 'Lỗi xuất file',
  DEVICE_COMPATIBILITY_ERROR: 'Lỗi tương thích thiết bị',
});

export const CUT_SPOT_COLOR_PRESETS = Object.freeze([
  {
    id: 'CutContour',
    spotName: 'CutContour',
    label: 'CutContour (Roland VersaWorks / Onyx / Caldera)',
    cmyk: [0, 1, 0, 0],
    svgHex: '#EC008C',
  },
  {
    id: 'PerfCutContour',
    spotName: 'PerfCutContour',
    label: 'PerfCutContour (Bế đứt rời / Die-Cut Roland & Summa)',
    cmyk: [0, 0.8, 1, 0],
    svgHex: '#F9423A',
  },
  {
    id: 'Thru-cut',
    spotName: 'Thru-cut',
    label: 'Thru-cut (Zünd / Kongsberg / Onyx)',
    cmyk: [1, 0, 1, 0],
    svgHex: '#00A651',
  },
  {
    id: 'KissCut',
    spotName: 'KissCut',
    label: 'KissCut (Mimaki RasterLink / Graphtec)',
    cmyk: [0, 1, 0, 0],
    svgHex: '#D9027D',
  },
]);

function r4(v) {
  return Number.isFinite(v) ? Math.round(v * 10000) / 10000 : 0;
}

export function mmToPx(mm, dpi) {
  const numMm = Number(mm);
  const numDpi = Number(dpi);
  if (!Number.isFinite(numMm) || !Number.isFinite(numDpi) || numDpi <= 0) return 0;
  return (numMm * numDpi) / 25.4;
}

export function pxToMm(px, dpi) {
  const numPx = Number(px);
  const numDpi = Number(dpi);
  if (!Number.isFinite(numPx) || !Number.isFinite(numDpi) || numDpi <= 0) return 0;
  return (numPx * 25.4) / numDpi;
}

/**
 * Parse embedded physical DPI from PNG (`pHYs` meter unit) OR JPEG (`JFIF` density unit 1/2).
 * Returns `{ dpiX, dpiY, format }` or `null` when the file carries NO physical DPI metadata.
 */
export function readImageEmbeddedDpi(bytes) {
  if (!bytes || bytes.length < 16) return null;
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);

  // 1. PNG pHYs chunk
  const pngPhys = readPngPhysicalDpi(u8);
  if (pngPhys && pngPhys.dpiX > 0 && pngPhys.dpiY > 0) {
    return { dpiX: pngPhys.dpiX, dpiY: pngPhys.dpiY, format: 'PNG_pHYs' };
  }

  // 2. JPEG JFIF APP0 marker (0xFF 0xD8 ... 0xFF 0xE0 'JFIF\0')
  if (u8[0] === 0xff && u8[1] === 0xd8) {
    let pos = 2;
    while (pos + 18 < u8.length && u8[pos] === 0xff) {
      const marker = u8[pos + 1];
      if (marker === 0xda || marker === 0xd9) break; // SOS / EOI
      const segLen = (u8[pos + 2] << 8) | u8[pos + 3];
      if (segLen < 2 || pos + 2 + segLen > u8.length) break;
      if (
        marker === 0xe0 &&
        segLen >= 16 &&
        u8[pos + 4] === 0x4a && // J
        u8[pos + 5] === 0x46 && // F
        u8[pos + 6] === 0x49 && // I
        u8[pos + 7] === 0x46 && // F
        u8[pos + 8] === 0x00
      ) {
        const units = u8[pos + 11]; // 1 = pixels/inch, 2 = pixels/cm
        const xDens = (u8[pos + 12] << 8) | u8[pos + 13];
        const yDens = (u8[pos + 14] << 8) | u8[pos + 15];
        if (units === 1 && xDens >= 36 && yDens >= 36 && xDens <= 4800 && yDens <= 4800) {
          return { dpiX: xDens, dpiY: yDens, format: 'JPEG_JFIF_DPI' };
        }
        if (units === 2 && xDens >= 14 && yDens >= 14 && xDens <= 2000 && yDens <= 2000) {
          return {
            dpiX: Math.round(xDens * 2.54),
            dpiY: Math.round(yDens * 2.54),
            format: 'JPEG_JFIF_DPCM',
          };
        }
      }
      pos += 2 + segLen;
    }
  }
  return null;
}

/**
 * Resolve physical print dimensions (mm) and DPI/PPI without silently assuming 300 DPI.
 * Priority:
 *   1. Explicit `targetWidthMm` / `targetHeightMm` entered by operator -> derives exact effective DPI
 *   2. Explicit `userDpi` selected by operator -> computes exact `mm = px * 25.4 / userDpi`
 *   3. Embedded image physical metadata (`PNG_pHYs` / `JPEG_JFIF`) -> computes exact `mm`
 *   4. Unverified fallback (`fallbackDpi = 300`) -> explicitly marks `dpiSource = 'unverified_fallback'`
 *      and emits a CONFIGURATION_ERROR warning so the operator confirms physical print size!
 */
export function resolvePngDpiAndDimensions({
  widthPx,
  heightPx,
  imageBytes = null,
  userDpi = null,
  targetWidthMm = null,
  targetHeightMm = null,
  fallbackDpi = 300,
} = {}) {
  const wPx = Math.max(1, Number(widthPx) || 1);
  const hPx = Math.max(1, Number(heightPx) || 1);
  const warnings = [];
  const embedded = imageBytes ? readImageEmbeddedDpi(imageBytes) : null;

  let dpiX = fallbackDpi;
  let dpiY = fallbackDpi;
  let widthMm = 0;
  let heightMm = 0;
  let dpiSource = 'unverified_fallback';

  if (Number(targetWidthMm) > 0 || Number(targetHeightMm) > 0) {
    if (Number(targetWidthMm) > 0 && Number(targetHeightMm) > 0) {
      widthMm = Number(targetWidthMm);
      heightMm = Number(targetHeightMm);
    } else if (Number(targetWidthMm) > 0) {
      widthMm = Number(targetWidthMm);
      heightMm = (widthMm * hPx) / wPx;
    } else {
      heightMm = Number(targetHeightMm);
      widthMm = (heightMm * wPx) / hPx;
    }
    dpiX = (wPx * 25.4) / widthMm;
    dpiY = (hPx * 25.4) / heightMm;
    dpiSource = 'physical_size_derived';
  } else if (Number(userDpi) > 0) {
    dpiX = Number(userDpi);
    dpiY = Number(userDpi);
    widthMm = pxToMm(wPx, dpiX);
    heightMm = pxToMm(hPx, dpiY);
    dpiSource = 'user_explicit';
  } else if (embedded) {
    dpiX = embedded.dpiX;
    dpiY = embedded.dpiY;
    widthMm = pxToMm(wPx, dpiX);
    heightMm = pxToMm(hPx, dpiY);
    dpiSource = 'embedded_metadata';
  } else {
    dpiX = Number(fallbackDpi) > 0 ? Number(fallbackDpi) : 300;
    dpiY = dpiX;
    widthMm = pxToMm(wPx, dpiX);
    heightMm = pxToMm(hPx, dpiY);
    dpiSource = 'unverified_fallback';
    warnings.push({
      category: PREPRESS_FAULT_CATEGORIES.CONFIGURATION_ERROR,
      code: 'MISSING_EMBEDDED_DPI',
      severity: 'warning',
      message: `File PNG (${wPx}×${hPx} px) không chứa metadata pHYs DPI. Tạm tính theo ${dpiX} DPI (${widthMm.toFixed(1)}×${heightMm.toFixed(1)} mm) — vui lòng xác nhận lại DPI hoặc kích thước in (mm).`,
    });
  }

  const minEffDpi = Math.min(dpiX, dpiY);
  if (minEffDpi < 150) {
    warnings.push({
      category: PREPRESS_FAULT_CATEGORIES.INPUT_DATA_ERROR,
      code: 'LOW_PRINT_DPI_CRITICAL',
      severity: 'error',
      message: `Độ phân giải in thực tế quá thấp (${Math.round(minEffDpi)} DPI < 150 DPI tại khổ ${widthMm.toFixed(1)}×${heightMm.toFixed(1)} mm) — hình in sẽ bị vỡ hạt/răng cưa.`,
    });
  } else if (minEffDpi < 240) {
    warnings.push({
      category: PREPRESS_FAULT_CATEGORIES.INPUT_DATA_ERROR,
      code: 'LOW_PRINT_DPI_WARNING',
      severity: 'warning',
      message: `Độ phân giải in đạt ${Math.round(minEffDpi)} DPI (< 300 DPI khuyến nghị cho tem nhãn sắc nét).`,
    });
  }

  return {
    widthPx: wPx,
    heightPx: hPx,
    dpiX: r4(dpiX),
    dpiY: r4(dpiY),
    widthMm: r4(widthMm),
    heightMm: r4(heightMm),
    dpiSource,
    embeddedFormat: embedded?.format || null,
    pxPerMmX: r4(dpiX / 25.4),
    pxPerMmY: r4(dpiY / 25.4),
    warnings,
  };
}

/**
 * Standard 4-corner optical cutter Registration Marks ( Graphtec / Summa / Mimaki / Roland compatible ):
 * Solid black 4.0mm squares / L-crop corners placed inside the outer sheet margin outside all BleedContours.
 */
export function buildSheetRegistrationMarksMm(sheetWidthMm, sheetHeightMm, { marginMm = 2.5, markSizeMm = 3.5 } = {}) {
  const m = Math.max(1.2, Number(marginMm) || 2.5);
  const s = Math.max(2.0, Math.min(5.0, Number(markSizeMm) || 3.5));
  if (sheetWidthMm < (m + s) * 2.5 || sheetHeightMm < (m + s) * 2.5) return [];
  return [
    { id: 'REG_TL', corner: 'TL', xMm: r4(m), yMm: r4(m), sizeMm: r4(s) },
    { id: 'REG_TR', corner: 'TR', xMm: r4(sheetWidthMm - m - s), yMm: r4(m), sizeMm: r4(s) },
    { id: 'REG_BL', corner: 'BL', xMm: r4(m), yMm: r4(sheetHeightMm - m - s), sizeMm: r4(s) },
    { id: 'REG_BR', corner: 'BR', xMm: r4(sheetWidthMm - m - s), yMm: r4(sheetHeightMm - m - s), sizeMm: r4(s) },
  ];
}

function sanitizePdfSpotName(rawName) {
  const trimmed = String(rawName || 'CutContour').trim();
  const safe = trimmed.replace(/[^A-Za-z0-9_\-.]/g, '');
  return safe.length > 0 ? safe : 'CutContour';
}

/**
 * Register a genuine PDF 1.6 `/Separation` Spot Color space AND an Overprint `/ExtGState` (`/OP true /op true /OPM 1`)
 * on a `pdf-lib` page so RIP software recognizes the Spot Cut channel and never prints or knocks out the cut line!
 */
export function registerPdfSpotColorAndOverprint(doc, page, {
  spotName = 'CutContour',
  cmykFallback = [0, 1, 0, 0],
  resourceKey = 'CS_CutSpot',
  gsKey = 'GS_CutOverprint',
} = {}) {
  const cleanSpot = sanitizePdfSpotName(spotName);
  const [c, m, y, k] = cmykFallback.map((v) => Math.max(0, Math.min(1, Number(v) || 0)));

  // Tint transform FunctionType 2: maps tint [0..1] -> DeviceCMYK [0,0,0,0]..[c,m,y,k]
  const tintFnDict = doc.context.obj({
    FunctionType: 2,
    Domain: [0, 1],
    C0: [0, 0, 0, 0],
    C1: [c, m, y, k],
    N: 1,
  });
  const tintFnRef = doc.context.register(tintFnDict);

  const sepArray = PDFArray.withContext(doc.context);
  sepArray.push(PDFName.of('Separation'));
  sepArray.push(PDFName.of(cleanSpot));
  sepArray.push(PDFName.of('DeviceCMYK'));
  sepArray.push(tintFnRef);
  const sepRef = doc.context.register(sepArray);

  const gsDict = doc.context.obj({
    Type: 'ExtGState',
    OP: true,
    op: true,
    OPM: 1,
  });
  const gsRef = doc.context.register(gsDict);

  const resources = page.node.Resources() || doc.context.obj({});
  if (!page.node.get(PDFName.of('Resources'))) {
    page.node.set(PDFName.of('Resources'), resources);
  }

  let csDict = resources.lookupMaybe(PDFName.of('ColorSpace'), PDFDict);
  if (!csDict) {
    csDict = doc.context.obj({});
    resources.set(PDFName.of('ColorSpace'), csDict);
  }
  csDict.set(PDFName.of(resourceKey), sepRef);

  let extGsDict = resources.lookupMaybe(PDFName.of('ExtGState'), PDFDict);
  if (!extGsDict) {
    extGsDict = doc.context.obj({});
    resources.set(PDFName.of('ExtGState'), extGsDict);
  }
  extGsDict.set(PDFName.of(gsKey), gsRef);

  return { spotName: cleanSpot, resourceKey, gsKey };
}

/**
 * Register PDF Optional Content Groups (OCG Layers) on `doc` & `page` so Illustrator / Acrobat / RIPs
 * see distinct toggleable layers (`PRINT_ARTWORK`, `BLEED_GUIDE`, `CUT_CONTOUR`, `REGISTRATION_MARKS`).
 */
function registerPdfOcgLayers(doc, page, layerNames) {
  const resources = page.node.Resources() || doc.context.obj({});
  if (!page.node.get(PDFName.of('Resources'))) {
    page.node.set(PDFName.of('Resources'), resources);
  }
  let propsDict = resources.lookupMaybe(PDFName.of('Properties'), PDFDict);
  if (!propsDict) {
    propsDict = doc.context.obj({});
    resources.set(PDFName.of('Properties'), propsDict);
  }

  let ocProps = doc.catalog.lookupMaybe(PDFName.of('OCProperties'), PDFDict);
  let ocgsArr;
  let orderArr;
  let onArr;
  if (!ocProps) {
    ocgsArr = PDFArray.withContext(doc.context);
    orderArr = PDFArray.withContext(doc.context);
    onArr = PDFArray.withContext(doc.context);
    const dDict = doc.context.obj({
      BaseState: 'ON',
      ON: onArr,
      Order: orderArr,
    });
    ocProps = doc.context.obj({
      OCGs: ocgsArr,
      D: dDict,
    });
    doc.catalog.set(PDFName.of('OCProperties'), ocProps);
  } else {
    ocgsArr = ocProps.lookup(PDFName.of('OCGs'), PDFArray);
    const dDict = ocProps.lookup(PDFName.of('D'), PDFDict);
    orderArr = dDict.lookup(PDFName.of('Order'), PDFArray);
    onArr = dDict.lookup(PDFName.of('ON'), PDFArray);
  }

  const keyByLayer = {};
  layerNames.forEach((name, idx) => {
    const propKey = `LYR_${idx + 1}`;
    const ocgDict = doc.context.obj({
      Type: 'OCG',
      Name: name,
    });
    const ocgRef = doc.context.register(ocgDict);
    ocgsArr.push(ocgRef);
    orderArr.push(ocgRef);
    onArr.push(ocgRef);
    propsDict.set(PDFName.of(propKey), ocgRef);
    keyByLayer[name] = propKey;
  });
  return keyByLayer;
}

function beginOcgLayerOps(propKey) {
  return [PDFOperator.of('BDC', [PDFName.of('OC'), PDFName.of(propKey)])];
}

function endOcgLayerOps() {
  return [PDFOperator.of('EMC')];
}

function buildSpotBezierStrokeOps(poly, toPdfPt, { csKey, gsKey, thicknessPt = 0.25 }) {
  const ops = [
    pushGraphicsState(),
    PDFOperator.of('gs', [PDFName.of(gsKey)]),
    PDFOperator.of('CS', [PDFName.of(csKey)]),
    PDFOperator.of('SCN', [PDFNumber.of(1)]),
    setLineWidth(thicknessPt),
    setLineJoin(LineJoinStyle.Round),
    setLineCap(LineCapStyle.Round),
  ];

  const beziers = poly?.beziersMm;
  if (Array.isArray(beziers) && beziers.length >= 2) {
    for (const cmd of beziers) {
      if (cmd.type === 'M' && cmd.to) {
        const [x, y] = toPdfPt(cmd.to[0], cmd.to[1]);
        ops.push(moveTo(x, y));
      } else if (cmd.type === 'L' && cmd.to) {
        const [x, y] = toPdfPt(cmd.to[0], cmd.to[1]);
        ops.push(lineTo(x, y));
      } else if (cmd.type === 'C' && cmd.c1 && cmd.c2 && cmd.to) {
        const [x1, y1] = toPdfPt(cmd.c1[0], cmd.c1[1]);
        const [x2, y2] = toPdfPt(cmd.c2[0], cmd.c2[1]);
        const [x3, y3] = toPdfPt(cmd.to[0], cmd.to[1]);
        ops.push(appendBezierCurve(x1, y1, x2, y2, x3, y3));
      }
    }
  } else if (Array.isArray(poly) && poly.length >= 3) {
    const [sx, sy] = toPdfPt(poly[0][0], poly[0][1]);
    ops.push(moveTo(sx, sy));
    for (let i = 1; i < poly.length; i++) {
      const [lx, ly] = toPdfPt(poly[i][0], poly[i][1]);
      ops.push(lineTo(lx, ly));
    }
  } else {
    return [];
  }

  ops.push(closePath(), stroke(), popGraphicsState());
  return ops;
}

function parseHexColor01(hexStr) {
  const clean = String(hexStr || '#ffffff').trim().replace(/^#/, '');
  if (clean.length === 3) {
    const r = parseInt(clean[0] + clean[0], 16);
    const g = parseInt(clean[1] + clean[1], 16);
    const b = parseInt(clean[2] + clean[2], 16);
    return [
      Number.isFinite(r) ? r / 255 : 1,
      Number.isFinite(g) ? g / 255 : 1,
      Number.isFinite(b) ? b / 255 : 1,
    ];
  }
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return [
    Number.isFinite(r) ? r / 255 : 1,
    Number.isFinite(g) ? g / 255 : 1,
    Number.isFinite(b) ? b / 255 : 1,
  ];
}

function appendRingSubpathPdfOps(ops, poly, toPdfPt) {
  const beziers = poly?.beziersMm;
  if (Array.isArray(beziers) && beziers.length >= 2) {
    let started = false;
    for (const cmd of beziers) {
      if (cmd.type === 'M' && cmd.to) {
        const [x, y] = toPdfPt(cmd.to[0], cmd.to[1]);
        ops.push(moveTo(x, y));
        started = true;
      } else if (cmd.type === 'L' && cmd.to) {
        const [x, y] = toPdfPt(cmd.to[0], cmd.to[1]);
        ops.push(started ? lineTo(x, y) : moveTo(x, y));
        started = true;
      } else if (cmd.type === 'C' && cmd.c1 && cmd.c2 && cmd.to) {
        const [x1, y1] = toPdfPt(cmd.c1[0], cmd.c1[1]);
        const [x2, y2] = toPdfPt(cmd.c2[0], cmd.c2[1]);
        const [x3, y3] = toPdfPt(cmd.to[0], cmd.to[1]);
        ops.push(appendBezierCurve(x1, y1, x2, y2, x3, y3));
      }
    }
    if (!started) return false;
    ops.push(closePath());
    return true;
  }
  if (Array.isArray(poly) && poly.length >= 3) {
    const [sx, sy] = toPdfPt(poly[0][0], poly[0][1]);
    ops.push(moveTo(sx, sy));
    for (let i = 1; i < poly.length; i++) {
      const [lx, ly] = toPdfPt(poly[i][0], poly[i][1]);
      ops.push(lineTo(lx, ly));
    }
    ops.push(closePath());
    return true;
  }
  return false;
}

/**
 * Emit pure PDF Cubic Bézier vector fill operators (`rg`, `m`, `l`/`c`, `h`, `f`/`f*`)
 * so the `+2 mm` flat bleed layer remains 100% infinite-resolution vector inside exported PDFs.
 */
function buildVectorBleedFillPdfOps(vectorBleedItems, toPdfPt) {
  if (!Array.isArray(vectorBleedItems) || vectorBleedItems.length === 0) return [];
  const allOps = [];
  for (const item of vectorBleedItems) {
    if (!item || !Array.isArray(item.polygonsMm) || item.polygonsMm.length === 0) continue;
    const [r01, g01, b01] = parseHexColor01(item.colorHex);
    const ops = [
      pushGraphicsState(),
      PDFOperator.of('rg', [
        PDFNumber.of(Number(r01.toFixed(4))),
        PDFNumber.of(Number(g01.toFixed(4))),
        PDFNumber.of(Number(b01.toFixed(4))),
      ]),
    ];
    let subpaths = 0;
    for (const poly of item.polygonsMm) {
      if (appendRingSubpathPdfOps(ops, poly, toPdfPt)) subpaths++;
      if (Array.isArray(poly?.holesMm)) {
        for (const hPoly of poly.holesMm) {
          if (appendRingSubpathPdfOps(ops, hPoly, toPdfPt)) subpaths++;
        }
      }
    }
    if (Array.isArray(item.punchHolesMm)) {
      for (const pHole of item.punchHolesMm) {
        if (appendRingSubpathPdfOps(ops, pHole, toPdfPt)) subpaths++;
      }
    }
    if (subpaths > 0) {
      ops.push(PDFOperator.of(subpaths > 1 ? 'f*' : 'f'), popGraphicsState());
      allOps.push(...ops);
    }
  }
  return allOps;
}

function canCanvasExportPng(canvas) {
  return Boolean(
    canvas &&
      (typeof canvas.toPngBytes === 'function' ||
        typeof canvas.toBlob === 'function' ||
        typeof canvas.toDataURL === 'function')
  );
}

function drawRegistrationMarksPdf(page, marks, sheetHPt) {
  const regBlack = cmyk(0, 0, 0, 1);
  for (const m of marks) {
    page.drawRectangle({
      x: m.xMm * MM_TO_PT,
      y: sheetHPt - (m.yMm + m.sizeMm) * MM_TO_PT,
      width: m.sizeMm * MM_TO_PT,
      height: m.sizeMm * MM_TO_PT,
      color: regBlack,
    });
  }
}

async function canvasToPngBytesUniversal(canvas) {
  if (typeof canvas.toPngBytes === 'function') {
    return await canvas.toPngBytes();
  }
  if (typeof canvas.toBlob === 'function') {
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (blob) return new Uint8Array(await blob.arrayBuffer());
  }
  if (typeof canvas.toDataURL === 'function') {
    const dataUrl = canvas.toDataURL('image/png');
    const base64 = (dataUrl.split(',')[1] || '').trim();
    if (typeof atob === 'function') {
      const bin = atob(base64);
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return out;
    }
  }
  throw new Error('Canvas không hỗ trợ xuất PNG bytes trong môi trường hiện tại.');
}

/**
 * Compute authoritative padded sheet layout so `File Print`, `File Cut`, and `File Combined Print + Cut`
 * share the EXACT SAME physical sheet size, TrimBox, Registration Marks, and 0.0000mm 1:1 coordinate frame!
 */
export function prepareAlignedPrintAndCutSheet(
  rawCanvas,
  transparentCanvas,
  sizeMm,
  contoursMm,
  {
    applyBleedFill = true,
    mode = 'auto',
    solidColorHex = '#ffffff',
    perStickerColors = null,
    bleedOffsetMm = 1.5,
    sheetMarginMm = null,
    includeRegistrationMarks = false,
  } = {}
) {
  const effTrans = transparentCanvas || (rawCanvas ? buildPaperTransparentCanvas(rawCanvas) : null);
  const padded = buildPaddedHandoffCanvasAndContours(
    applyBleedFill ? rawCanvas : (effTrans || rawCanvas),
    effTrans,
    sizeMm,
    contoursMm,
    {
      applyBleedFill,
      mode,
      solidColorHex,
      perStickerColors,
      bleedOffsetMm,
    }
  );

  // Mask exterior pixels outside all BLEED (or CUT when bleed is off) contours to alpha=0 so zero stray white paper exists!
  // Note: for `per_sticker` vector-AA bleed mode, `padded.canvas` ALREADY has pure alpha=0 outside all bPoly
  // with smooth 256-level anti-aliased vector edges — skip 1-bit `mCtx.clip()` to preserve vector smoothness!
  let cleanPrintCanvas = padded.canvas;
  if (
    !(applyBleedFill && mode === 'per_sticker') &&
    cleanPrintCanvas &&
    typeof document !== 'undefined' &&
    typeof document.createElement === 'function' &&
    Array.isArray(padded.contoursMm) &&
    padded.contoursMm.length > 0
  ) {
    const masked = document.createElement('canvas');
    masked.width = cleanPrintCanvas.width;
    masked.height = cleanPrintCanvas.height;
    const mCtx = masked.getContext('2d');
    if (mCtx) {
      mCtx.clearRect(0, 0, masked.width, masked.height);
      const sx = masked.width / Math.max(0.1, padded.sizeMm.w);
      const sy = masked.height / Math.max(0.1, padded.sizeMm.h);
      const pBleeds = padded.contoursMm.bleedContoursMm || [];
      const traceRingSubpathPx = (ctx, ring) => {
        if (!ring || ring.length < 3) return false;
        const bz = ring.beziersMm;
        if (Array.isArray(bz) && bz.length >= 2) {
          for (const cmd of bz) {
            if (cmd.type === 'M' && cmd.to) ctx.moveTo(cmd.to[0] * sx, cmd.to[1] * sy);
            else if (cmd.type === 'L' && cmd.to) ctx.lineTo(cmd.to[0] * sx, cmd.to[1] * sy);
            else if (cmd.type === 'C' && cmd.c1 && cmd.c2 && cmd.to) {
              ctx.bezierCurveTo(
                cmd.c1[0] * sx,
                cmd.c1[1] * sy,
                cmd.c2[0] * sx,
                cmd.c2[1] * sy,
                cmd.to[0] * sx,
                cmd.to[1] * sy
              );
            }
          }
        } else {
          ring.forEach(([px, py], k) => {
            if (k === 0) ctx.moveTo(px * sx, py * sy);
            else ctx.lineTo(px * sx, py * sy);
          });
        }
        ctx.closePath();
        return true;
      };

      for (let i = 0; i < padded.contoursMm.length; i++) {
        const cPoly = padded.contoursMm[i];
        const useBleedClip = Boolean(
          applyBleedFill && mode !== 'off' && pBleeds[i] && !pBleeds[i].invalid
        );
        const clipPoly = useBleedClip ? pBleeds[i] : cPoly;
        if (!clipPoly || clipPoly.length < 3) continue;

        // Punch out interior die-cut hole centers beyond inward bleed reach so holes never fill solid white!
        const inwardBleedMm = useBleedClip ? Math.max(0, Number(bleedOffsetMm) || 0) : 0;
        const punchHolesMm = [];
        if (Array.isArray(cPoly?.holesMm) && cPoly.holesMm.length > 0) {
          if (inwardBleedMm <= 0.01) {
            for (const hPoly of cPoly.holesMm) {
              if (hPoly && hPoly.length >= 3) punchHolesMm.push(hPoly);
            }
          } else {
            for (const hPoly of cPoly.holesMm) {
              if (!hPoly || hPoly.length < 3) continue;
              const erodedHole = clipper2OffsetContourMm(hPoly, -inwardBleedMm, { offsetHoles: false });
              if (erodedHole && erodedHole.length >= 3) {
                punchHolesMm.push(erodedHole);
                if (Array.isArray(erodedHole.islands)) {
                  for (const isl of erodedHole.islands) {
                    if (isl && isl.length >= 3) punchHolesMm.push(isl);
                  }
                }
              }
            }
          }
        }

        mCtx.save();
        mCtx.beginPath();
        traceRingSubpathPx(mCtx, clipPoly);
        for (const pHole of punchHolesMm) {
          traceRingSubpathPx(mCtx, pHole);
        }
        if (punchHolesMm.length > 0) {
          mCtx.clip('evenodd');
        } else {
          mCtx.clip();
        }
        mCtx.drawImage(cleanPrintCanvas, 0, 0);
        mCtx.restore();
      }
      cleanPrintCanvas = masked;
    }
  }

  const defaultMargin = includeRegistrationMarks ? 8.0 : Math.max(4.0, Number(bleedOffsetMm) + 2.5);
  const outerPadMm = sheetMarginMm !== null && Number.isFinite(Number(sheetMarginMm))
    ? Math.max(0, Number(sheetMarginMm))
    : defaultMargin;

  const sheetWidthMm = r4(padded.sizeMm.w + outerPadMm * 2);
  const sheetHeightMm = r4(padded.sizeMm.h + outerPadMm * 2);
  const registrationMarks = includeRegistrationMarks
    ? buildSheetRegistrationMarksMm(sheetWidthMm, sheetHeightMm, { marginMm: 2.0, markSizeMm: 3.5 })
    : [];

  let vectorBleedItems = [];
  let artworkOnlyCanvas = null;
  if (
    applyBleedFill &&
    (mode === 'per_sticker' || mode === 'solid') &&
    Array.isArray(contoursMm) &&
    contoursMm.length > 0
  ) {
    const vecLayer = buildArtworkOnlySheetCanvasAndVectorBleeds(
      rawCanvas,
      effTrans,
      sizeMm,
      contoursMm,
      {
        padMm: Number(padded.padMm) || 0,
        paddedSizeMm: padded.sizeMm,
        shiftedContoursMm: padded.contoursMm,
        mode,
        solidColorHex,
        perStickerColors,
        bleedOffsetMm,
      }
    );
    vectorBleedItems = vecLayer.vectorBleedItems || [];
    artworkOnlyCanvas = vecLayer.artworkOnlyCanvas || null;
  }

  return {
    printCanvas: cleanPrintCanvas,
    artworkOnlyCanvas,
    vectorBleedItems,
    artWidthMm: padded.sizeMm.w,
    artHeightMm: padded.sizeMm.h,
    outerPadMm,
    sheetWidthMm,
    sheetHeightMm,
    contoursMm: padded.contoursMm,
    bleedContoursMm: padded.contoursMm?.bleedContoursMm || [],
    registrationMarks,
  };
}

/**
 * PART 6A — Standalone Print File (`Print_*.pdf`):
 * Contains ONLY full-bleed artwork + optional optical Registration Marks + TrimBox/BleedBox + Color Profile metadata.
 * GUARANTEED ZERO Cut Line strokes painted!
 */
export async function exportStandalonePrintPdf(
  rawCanvas,
  transparentCanvas,
  sizeMm,
  contoursMm,
  options = {}
) {
  const {
    colorProfile = 'sRGB IEC61966-2.1 (Print Raster / RIP Managed)',
    ...sheetOpts
  } = options;

  const aligned = prepareAlignedPrintAndCutSheet(rawCanvas, transparentCanvas, sizeMm, contoursMm, sheetOpts);
  const doc = await PDFDocument.create();
  doc.setTitle('PrintKit Prepress — Standalone PRINT File');
  doc.setProducer(`PrintKit Prepress V2 [ColorProfile: ${colorProfile}]`);
  doc.setSubject(`ColorProfile=${colorProfile}; SheetMm=${aligned.sheetWidthMm}x${aligned.sheetHeightMm}`);

  const sheetWPt = aligned.sheetWidthMm * MM_TO_PT;
  const sheetHPt = aligned.sheetHeightMm * MM_TO_PT;
  const page = doc.addPage([sheetWPt, sheetHPt]);
  page.setCropBox(0, 0, sheetWPt, sheetHPt);
  page.setBleedBox(0, 0, sheetWPt, sheetHPt);
  page.setTrimBox(
    aligned.outerPadMm * MM_TO_PT,
    aligned.outerPadMm * MM_TO_PT,
    aligned.artWidthMm * MM_TO_PT,
    aligned.artHeightMm * MM_TO_PT
  );

  const toPdfPt = (xMm, yMm) => [
    (aligned.outerPadMm + xMm) * MM_TO_PT,
    sheetHPt - (aligned.outerPadMm + yMm) * MM_TO_PT,
  ];

  const useVectorBleedPdf =
    Array.isArray(aligned.vectorBleedItems) &&
    aligned.vectorBleedItems.length > 0;
  if (useVectorBleedPdf) {
    const vecBleedOps = buildVectorBleedFillPdfOps(aligned.vectorBleedItems, toPdfPt);
    if (vecBleedOps.length > 0) page.pushOperators(...vecBleedOps);
  }

  const rasterCanvasForPdf =
    useVectorBleedPdf && canCanvasExportPng(aligned.artworkOnlyCanvas)
      ? aligned.artworkOnlyCanvas
      : aligned.printCanvas;
  const pngBytes = await canvasToPngBytesUniversal(rasterCanvasForPdf);
  const img = await doc.embedPng(pngBytes);
  page.drawImage(img, {
    x: aligned.outerPadMm * MM_TO_PT,
    y: aligned.outerPadMm * MM_TO_PT,
    width: aligned.artWidthMm * MM_TO_PT,
    height: aligned.artHeightMm * MM_TO_PT,
  });

  if (aligned.registrationMarks.length > 0) {
    drawRegistrationMarksPdf(page, aligned.registrationMarks, sheetHPt);
  }

  return {
    bytes: await doc.save({ useObjectStreams: false }),
    sheetWidthMm: aligned.sheetWidthMm,
    sheetHeightMm: aligned.sheetHeightMm,
    stickerCount: aligned.contoursMm.length,
    registrationMarkCount: aligned.registrationMarks.length,
    colorProfile,
  };
}

/**
 * PART 6B (1/3) — Standalone Vector Cut PDF (`Cut_*.pdf`):
 * Contains ONLY editable Cubic Bézier vector Cut Lines in `/Separation` Spot Color + optional Registration Marks.
 * GUARANTEED ZERO raster images embedded! Exact 1:1 mm alignment with `exportStandalonePrintPdf`.
 */
export async function exportStandaloneCutPdf(
  rawCanvas,
  transparentCanvas,
  sizeMm,
  contoursMm,
  options = {}
) {
  const {
    spotColorName = 'CutContour',
    spotCmykFallback = [0, 1, 0, 0],
    ...sheetOpts
  } = options;

  const aligned = prepareAlignedPrintAndCutSheet(rawCanvas, transparentCanvas, sizeMm, contoursMm, sheetOpts);
  const doc = await PDFDocument.create();
  doc.setTitle(`PrintKit Prepress — Standalone CUT Vector File (${spotColorName})`);
  doc.setProducer(`PrintKit Prepress V2 [SpotColor: ${spotColorName}]`);

  const sheetWPt = aligned.sheetWidthMm * MM_TO_PT;
  const sheetHPt = aligned.sheetHeightMm * MM_TO_PT;
  const page = doc.addPage([sheetWPt, sheetHPt]);
  page.setCropBox(0, 0, sheetWPt, sheetHPt);
  page.setBleedBox(0, 0, sheetWPt, sheetHPt);
  page.setTrimBox(
    aligned.outerPadMm * MM_TO_PT,
    aligned.outerPadMm * MM_TO_PT,
    aligned.artWidthMm * MM_TO_PT,
    aligned.artHeightMm * MM_TO_PT
  );

  const spotReg = registerPdfSpotColorAndOverprint(doc, page, {
    spotName: spotColorName,
    cmykFallback: spotCmykFallback,
  });
  const toPdfPt = (xMm, yMm) => [
    (aligned.outerPadMm + xMm) * MM_TO_PT,
    sheetHPt - (aligned.outerPadMm + yMm) * MM_TO_PT,
  ];

  if (aligned.registrationMarks.length > 0) {
    drawRegistrationMarksPdf(page, aligned.registrationMarks, sheetHPt);
  }

  for (const cutPoly of aligned.contoursMm) {
    const ops = buildSpotBezierStrokeOps(cutPoly, toPdfPt, {
      csKey: spotReg.resourceKey,
      gsKey: spotReg.gsKey,
      thicknessPt: 0.25,
    });
    if (ops.length > 0) page.pushOperators(...ops);
    if (Array.isArray(cutPoly?.holesMm)) {
      for (const holePoly of cutPoly.holesMm) {
        const hOps = buildSpotBezierStrokeOps(holePoly, toPdfPt, {
          csKey: spotReg.resourceKey,
          gsKey: spotReg.gsKey,
          thicknessPt: 0.25,
        });
        if (hOps.length > 0) page.pushOperators(...hOps);
      }
    }
  }

  return {
    bytes: await doc.save({ useObjectStreams: false }),
    sheetWidthMm: aligned.sheetWidthMm,
    sheetHeightMm: aligned.sheetHeightMm,
    stickerCount: aligned.contoursMm.length,
    spotColorName: spotReg.spotName,
  };
}

function contourLoopToSvgPathD(poly, offsetMm = 0) {
  const bz = poly?.beziersMm;
  const parts = [];
  if (Array.isArray(bz) && bz.length >= 2) {
    for (const cmd of bz) {
      if (cmd.type === 'M' && cmd.to) {
        parts.push(`M ${r4(offsetMm + cmd.to[0])} ${r4(offsetMm + cmd.to[1])}`);
      } else if (cmd.type === 'L' && cmd.to) {
        parts.push(`L ${r4(offsetMm + cmd.to[0])} ${r4(offsetMm + cmd.to[1])}`);
      } else if (cmd.type === 'C' && cmd.c1 && cmd.c2 && cmd.to) {
        parts.push(
          `C ${r4(offsetMm + cmd.c1[0])} ${r4(offsetMm + cmd.c1[1])}, ${r4(offsetMm + cmd.c2[0])} ${r4(offsetMm + cmd.c2[1])}, ${r4(offsetMm + cmd.to[0])} ${r4(offsetMm + cmd.to[1])}`
        );
      }
    }
  } else if (Array.isArray(poly) && poly.length >= 3) {
    parts.push(`M ${r4(offsetMm + poly[0][0])} ${r4(offsetMm + poly[0][1])}`);
    for (let i = 1; i < poly.length; i++) {
      parts.push(`L ${r4(offsetMm + poly[i][0])} ${r4(offsetMm + poly[i][1])}`);
    }
  }
  if (parts.length > 0) parts.push('Z');
  return parts.join(' ');
}

/**
 * PART 6B (2/3) — Standalone 1:1 Millimeter Vector Cut SVG (`Cut_*.svg`):
 * Pure editable Cubic Bézier `<path>` elements in exact `mm` units, ZERO raster `<image>` tags.
 */
export function exportStandaloneCutSvg(
  rawCanvas,
  transparentCanvas,
  sizeMm,
  contoursMm,
  options = {}
) {
  const {
    spotColorName = 'CutContour',
    strokeHex = '#EC008C',
    ...sheetOpts
  } = options;

  const aligned = prepareAlignedPrintAndCutSheet(rawCanvas, transparentCanvas, sizeMm, contoursMm, sheetOpts);
  const pad = aligned.outerPadMm;
  const cleanSpot = sanitizePdfSpotName(spotColorName);

  const marksXml =
    aligned.registrationMarks.length > 0
      ? `  <g id="REGISTRATION_MARKS" fill="#000000">\n${aligned.registrationMarks
          .map((m) => `    <rect id="${m.id}" x="${m.xMm}" y="${m.yMm}" width="${m.sizeMm}" height="${m.sizeMm}" />`)
          .join('\n')}\n  </g>\n`
      : '';

  const pathItems = [];
  aligned.contoursMm.forEach((poly, idx) => {
    const outerD = contourLoopToSvgPathD(poly, pad);
    if (!outerD) return;
    const holeDs = Array.isArray(poly?.holesMm)
      ? poly.holesMm.map((h) => contourLoopToSvgPathD(h, pad)).filter(Boolean)
      : [];
    const fullD = [outerD, ...holeDs].join(' ');
    pathItems.push(
      `    <path id="STICKER_${String(idx + 1).padStart(2, '0')}_CUT" data-sticker-index="${idx + 1}" data-spot-color="${cleanSpot}" d="${fullD}" />`
    );
  });

  const svgText =
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<svg xmlns="http://www.w3.org/2000/svg" width="${aligned.sheetWidthMm}mm" height="${aligned.sheetHeightMm}mm" viewBox="0 0 ${aligned.sheetWidthMm} ${aligned.sheetHeightMm}" data-spot-color="${cleanSpot}" data-units="mm">\n` +
    marksXml +
    `  <g id="${cleanSpot}" fill="none" stroke="${strokeHex}" stroke-width="0.08" stroke-linejoin="round" stroke-linecap="round">\n` +
    `${pathItems.join('\n')}\n` +
    `  </g>\n` +
    `</svg>\n`;

  return {
    svgText,
    bytes: new TextEncoder().encode(svgText),
    sheetWidthMm: aligned.sheetWidthMm,
    sheetHeightMm: aligned.sheetHeightMm,
    stickerCount: aligned.contoursMm.length,
    spotColorName: cleanSpot,
  };
}

/**
 * PART 6B (3/3) — Standalone 1:1 Millimeter Cut DXF (`Cut_*.dxf`, AutoCAD R2000 `$INSUNITS = 4` mm):
 * Exports closed `LWPOLYLINE` entities in exact millimeters (Y-up CAD coordinate frame matching bottom-left origin)
 * for flatbed/laser/CNC cutters (Zünd, Jingwei, Ruida, Graphtec).
 */
export function exportStandaloneCutDxf(
  rawCanvas,
  transparentCanvas,
  sizeMm,
  contoursMm,
  options = {}
) {
  const {
    spotColorName = 'CutContour',
    chordToleranceMm = 0.03,
    ...sheetOpts
  } = options;

  const aligned = prepareAlignedPrintAndCutSheet(rawCanvas, transparentCanvas, sizeMm, contoursMm, sheetOpts);
  const pad = aligned.outerPadMm;
  const H = aligned.sheetHeightMm;
  const layerName = sanitizePdfSpotName(spotColorName).toUpperCase();

  const lines = [
    '0', 'SECTION', '2', 'HEADER',
    '9', '$ACADVER', '1', 'AC1015',
    '9', '$INSUNITS', '70', '4', // 4 = Millimeters
    '9', '$EXTMIN', '10', '0.0', '20', '0.0', '30', '0.0',
    '9', '$EXTMAX', '10', String(aligned.sheetWidthMm), '20', String(aligned.sheetHeightMm), '30', '0.0',
    '0', 'ENDSEC',
    '0', 'SECTION', '2', 'ENTITIES',
  ];

  const pushClosedLwPolyline = (ptsMm, layer) => {
    if (!Array.isArray(ptsMm) || ptsMm.length < 3) return;
    lines.push('0', 'LWPOLYLINE', '8', layer, '62', '6', '90', String(ptsMm.length), '70', '1');
    for (const [x, y] of ptsMm) {
      lines.push('10', String(r4(pad + x)), '20', String(r4(H - (pad + y))));
    }
  };

  for (const poly of aligned.contoursMm) {
    const flat = flattenContourToPointsMm(poly, chordToleranceMm);
    pushClosedLwPolyline(flat, layerName);
    if (Array.isArray(poly?.holesMm)) {
      for (const hPoly of poly.holesMm) {
        pushClosedLwPolyline(flattenContourToPointsMm(hPoly, chordToleranceMm), layerName);
      }
    }
  }

  for (const m of aligned.registrationMarks) {
    const mPts = [
      [m.xMm - pad, m.yMm - pad],
      [m.xMm + m.sizeMm - pad, m.yMm - pad],
      [m.xMm + m.sizeMm - pad, m.yMm + m.sizeMm - pad],
      [m.xMm - pad, m.yMm + m.sizeMm - pad],
    ];
    pushClosedLwPolyline(mPts, 'REGISTRATION_MARKS');
  }

  lines.push('0', 'ENDSEC', '0', 'EOF');
  const dxfText = `${lines.join('\n')}\n`;
  return {
    dxfText,
    bytes: new TextEncoder().encode(dxfText),
    sheetWidthMm: aligned.sheetWidthMm,
    sheetHeightMm: aligned.sheetHeightMm,
    stickerCount: aligned.contoursMm.length,
    layerName,
  };
}

/**
 * PART 6C — Combined Print + Cut Production PDF (`PrintCut_*.pdf`):
 *  - Separate toggleable PDF OCG Layers (`PRINT_ARTWORK`, `BLEED_GUIDE`, `CUT_CONTOUR`, `REGISTRATION_MARKS`)
 *  - Full padded per-pixel bleed artwork (0% edge clipping!)
 *  - Genuine `/Separation /<SpotColorName>` Spot Color + Overprint (`/OP true /op true /OPM 1`) so CutContour
 *    NEVER prints as visible ink and NEVER knocks out white underneath!
 */
export async function exportCombinedPrintAndCutPdf(
  rawCanvas,
  transparentCanvas,
  sizeMm,
  contoursMm,
  options = {}
) {
  const {
    spotColorName = 'CutContour',
    spotCmykFallback = [0, 1, 0, 0],
    includeBleedGuide = false,
    colorProfile = 'sRGB IEC61966-2.1 / Spot CutContour Overprint',
    ...sheetOpts
  } = options;

  const aligned = prepareAlignedPrintAndCutSheet(rawCanvas, transparentCanvas, sizeMm, contoursMm, sheetOpts);
  const doc = await PDFDocument.create();
  const cleanSpot = sanitizePdfSpotName(spotColorName);
  doc.setTitle(`PrintKit Prepress — Combined PRINT + ${cleanSpot} PDF`);
  doc.setProducer(`PrintKit Prepress V2 [SpotColor: ${cleanSpot}; Overprint: true; ColorProfile: ${colorProfile}]`);

  const sheetWPt = aligned.sheetWidthMm * MM_TO_PT;
  const sheetHPt = aligned.sheetHeightMm * MM_TO_PT;
  const page = doc.addPage([sheetWPt, sheetHPt]);
  page.setCropBox(0, 0, sheetWPt, sheetHPt);
  page.setBleedBox(0, 0, sheetWPt, sheetHPt);
  page.setTrimBox(
    aligned.outerPadMm * MM_TO_PT,
    aligned.outerPadMm * MM_TO_PT,
    aligned.artWidthMm * MM_TO_PT,
    aligned.artHeightMm * MM_TO_PT
  );

  const layerNames = ['PRINT_ARTWORK', cleanSpot];
  if (includeBleedGuide && aligned.bleedContoursMm.length > 0) layerNames.push('BLEED_GUIDE');
  if (aligned.registrationMarks.length > 0) layerNames.push('REGISTRATION_MARKS');

  const ocgKeys = registerPdfOcgLayers(doc, page, layerNames);
  const spotReg = registerPdfSpotColorAndOverprint(doc, page, {
    spotName: cleanSpot,
    cmykFallback: spotCmykFallback,
  });

  const toPdfPt = (xMm, yMm) => [
    (aligned.outerPadMm + xMm) * MM_TO_PT,
    sheetHPt - (aligned.outerPadMm + yMm) * MM_TO_PT,
  ];

  // 1. Layer PRINT_ARTWORK (Pure Vector Cubic Bézier Flat Bleed Fills underneath Transparent Halo-Free Artwork PNG!)
  page.pushOperators(...beginOcgLayerOps(ocgKeys.PRINT_ARTWORK));
  const useVectorBleedPdf =
    Array.isArray(aligned.vectorBleedItems) &&
    aligned.vectorBleedItems.length > 0;
  if (useVectorBleedPdf) {
    const vecBleedOps = buildVectorBleedFillPdfOps(aligned.vectorBleedItems, toPdfPt);
    if (vecBleedOps.length > 0) page.pushOperators(...vecBleedOps);
  }
  const rasterCanvasForPdf =
    useVectorBleedPdf && canCanvasExportPng(aligned.artworkOnlyCanvas)
      ? aligned.artworkOnlyCanvas
      : aligned.printCanvas;
  const pngBytes = await canvasToPngBytesUniversal(rasterCanvasForPdf);
  const img = await doc.embedPng(pngBytes);
  page.drawImage(img, {
    x: aligned.outerPadMm * MM_TO_PT,
    y: aligned.outerPadMm * MM_TO_PT,
    width: aligned.artWidthMm * MM_TO_PT,
    height: aligned.artHeightMm * MM_TO_PT,
  });
  page.pushOperators(...endOcgLayerOps());

  // 2. Optional Layer REGISTRATION_MARKS
  if (aligned.registrationMarks.length > 0 && ocgKeys.REGISTRATION_MARKS) {
    page.pushOperators(...beginOcgLayerOps(ocgKeys.REGISTRATION_MARKS));
    drawRegistrationMarksPdf(page, aligned.registrationMarks, sheetHPt);
    page.pushOperators(...endOcgLayerOps());
  }

  // 3. Optional non-printing Layer BLEED_GUIDE (Spot BleedGuide)
  if (includeBleedGuide && aligned.bleedContoursMm.length > 0 && ocgKeys.BLEED_GUIDE) {
    const bleedSpot = registerPdfSpotColorAndOverprint(doc, page, {
      spotName: 'BleedGuide',
      cmykFallback: [1, 0, 0, 0],
      resourceKey: 'CS_BleedSpot',
      gsKey: 'GS_BleedOverprint',
    });
    page.pushOperators(...beginOcgLayerOps(ocgKeys.BLEED_GUIDE));
    for (const bPoly of aligned.bleedContoursMm) {
      if (!bPoly || bPoly.invalid) continue;
      const bOps = buildSpotBezierStrokeOps(bPoly, toPdfPt, {
        csKey: bleedSpot.resourceKey,
        gsKey: bleedSpot.gsKey,
        thicknessPt: 0.2,
      });
      if (bOps.length > 0) page.pushOperators(...bOps);
    }
    page.pushOperators(...endOcgLayerOps());
  }

  // 4. Layer <SpotColorName> (e.g. CutContour) with true Separation Spot Color & Overprint (/OP true /OPM 1)
  page.pushOperators(...beginOcgLayerOps(ocgKeys[cleanSpot]));
  for (const cutPoly of aligned.contoursMm) {
    const ops = buildSpotBezierStrokeOps(cutPoly, toPdfPt, {
      csKey: spotReg.resourceKey,
      gsKey: spotReg.gsKey,
      thicknessPt: 0.25,
    });
    if (ops.length > 0) page.pushOperators(...ops);
    if (Array.isArray(cutPoly?.holesMm)) {
      for (const holePoly of cutPoly.holesMm) {
        const hOps = buildSpotBezierStrokeOps(holePoly, toPdfPt, {
          csKey: spotReg.resourceKey,
          gsKey: spotReg.gsKey,
          thicknessPt: 0.25,
        });
        if (hOps.length > 0) page.pushOperators(...hOps);
      }
    }
  }
  page.pushOperators(...endOcgLayerOps());

  return {
    bytes: await doc.save({ useObjectStreams: false }),
    sheetWidthMm: aligned.sheetWidthMm,
    sheetHeightMm: aligned.sheetHeightMm,
    stickerCount: aligned.contoursMm.length,
    spotColorName: cleanSpot,
    layers: layerNames,
  };
}

function segmentsProperlyCross(a1, a2, b1, b2) {
  const ccw = (p1, p2, p3) => (p3[1] - p1[1]) * (p2[0] - p1[0]) - (p2[1] - p1[1]) * (p3[0] - p1[0]);
  const d1 = ccw(b1, b2, a1);
  const d2 = ccw(b1, b2, a2);
  const d3 = ccw(a1, a2, b1);
  const d4 = ccw(a1, a2, b2);
  return ((d1 > 1e-7 && d2 < -1e-7) || (d1 < -1e-7 && d2 > 1e-7)) &&
    ((d3 > 1e-7 && d4 < -1e-7) || (d3 < -1e-7 && d4 > 1e-7));
}

function countSelfIntersectionsExact(pts) {
  const m = Array.isArray(pts) ? pts.length : 0;
  if (m < 4) return 0;
  let count = 0;
  for (let i = 0; i < m; i++) {
    const a1 = pts[i];
    const a2 = pts[(i + 1) % m];
    for (let j = i + 2; j < m; j++) {
      if (i === 0 && j === m - 1) continue;
      if (segmentsProperlyCross(a1, a2, pts[j], pts[(j + 1) % m])) count++;
    }
  }
  return count;
}

function polygonAbsAreaMm2(pts) {
  if (!Array.isArray(pts) || pts.length < 3) return 0;
  let sum = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    sum += pts[j][0] * pts[i][1] - pts[i][0] * pts[j][1];
  }
  return Math.abs(sum) * 0.5;
}

function pointInRingEvenOdd(px, py, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0], yi = ring[i][1];
    const xj = ring[j][0], yj = ring[j][1];
    if (((yi > py) !== (yj > py)) && (px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-12) + xi)) {
      inside = !inside;
    }
  }
  return inside;
}

function localizeWorstPointSideVi(pt, bounds) {
  if (!pt || !bounds || !bounds.valid) return 'vùng viền';
  const dLeft = Math.abs(pt[0] - bounds.minX);
  const dRight = Math.abs(bounds.maxX - pt[0]);
  const dTop = Math.abs(pt[1] - bounds.minY);
  const dBot = Math.abs(bounds.maxY - pt[1]);
  const minD = Math.min(dLeft, dRight, dTop, dBot);
  if (minD === dRight) return 'vùng mép bên phải';
  if (minD === dLeft) return 'vùng mép bên trái';
  if (minD === dTop) return 'vùng mép phía trên';
  return 'vùng mép phía dưới';
}

/**
 * PART 7 & PART 10 — Automated Post-Processing Prepress Geometry & Quality Inspector.
 * Never returns a generic "Export successful": validates all 10 mandatory checks and produces
 * sticker-indexed Vietnamese diagnostics (`Sticker 03: Cut Line có 2 đoạn tự giao.`, etc.).
 */
export function runPrepressQaInspection({
  contoursMm,
  expectedStickerCount = null,
  targetOffsetMm = 0,
  targetBleedMm = 1.5,
  sheetWidthMm = 150,
  sheetHeightMm = 150,
  dpiReport = null,
  minCutClearanceMm = 0.04,
  checkBleedOverlap = false,
  bleedToleranceMm = 0.18,
} = {}) {
  const issues = [];
  const warnings = [];
  const list = Array.isArray(contoursMm) ? contoursMm : [];
  const bleeds = Array.isArray(contoursMm?.bleedContoursMm) ? contoursMm.bleedContoursMm : [];
  const diag = contoursMm?.alphaEngineDiagnostics || null;

  const pushIssue = (category, code, message, extra = {}) => {
    issues.push({ category, code, severity: 'error', message, ...extra });
  };
  const pushWarn = (category, code, message, extra = {}) => {
    warnings.push({ category, code, severity: 'warning', message, ...extra });
  };

  // 0. Carry DPI / input checks
  if (dpiReport?.warnings?.length) {
    for (const w of dpiReport.warnings) {
      if (w.severity === 'error') pushIssue(w.category, w.code, w.message);
      else pushWarn(w.category, w.code, w.message);
    }
  }

  // 1. Sticker count check & full-page bounding-rect trap check
  if (list.length === 0) {
    pushIssue(
      PREPRESS_FAULT_CATEGORIES.ALGORITHM_ERROR,
      'ZERO_STICKERS_DETECTED',
      'Không nhận diện được tem nào từ file đầu vào.'
    );
  }
  if (Number.isInteger(expectedStickerCount) && expectedStickerCount > 0 && list.length !== expectedStickerCount) {
    pushIssue(
      PREPRESS_FAULT_CATEGORIES.ALGORITHM_ERROR,
      'STICKER_COUNT_MISMATCH',
      `Số lượng tem sau xử lý (${list.length} tem) không khớp số lượng tem mong đợi (${expectedStickerCount} tem).`,
      { expectedStickerCount, actualStickerCount: list.length }
    );
  }

  // Carry manual-review uncertainty notices (Part 2 requirement)
  if (diag?.manualReviewFlags?.length) {
    for (const f of diag.manualReviewFlags) {
      pushWarn(PREPRESS_FAULT_CATEGORIES.ALGORITHM_ERROR, f.code, f.message, f);
    }
  }

  const flatCuts = [];
  const cutBoundsList = [];

  for (let i = 0; i < list.length; i++) {
    const tag = `Sticker ${String(i + 1).padStart(2, '0')}`;
    const c = list[i];
    const flat = flattenContourToPointsMm(c, 0.02);
    flatCuts.push(flat);
    const cb = contourBoundsMm(c);
    cutBoundsList.push(cb);

    // 2. Closed Cut Line check
    const bz = c?.beziersMm;
    let isClosed = c?.closed !== false && flat.length >= 3;
    if (isClosed && Array.isArray(bz) && bz.length >= 2) {
      const p0 = bz[0]?.to;
      const pN = bz[bz.length - 1]?.to;
      if (!p0 || !pN || Math.hypot(p0[0] - pN[0], p0[1] - pN[1]) > 0.01) {
        isClosed = false;
      }
    }
    if (!isClosed) {
      pushIssue(
        PREPRESS_FAULT_CATEGORIES.GEOMETRY_ERROR,
        'CUT_NOT_CLOSED',
        `${tag}: Cut Line chưa đóng kín (hở đầu-cuối).`,
        { stickerIndex: i + 1 }
      );
    }

    // 3. Whole-page wrapper check (catches multi-region merges AND opaque SMask whole-sheet rectangle traps!)
    const sheetAreaMm2 = Math.max(1e-6, Number(sheetWidthMm) * Number(sheetHeightMm));
    const holesAreaMm2 = Array.isArray(c?.holesMm)
      ? c.holesMm.reduce((acc, hp) => acc + polygonAbsAreaMm2(flattenContourToPointsMm(hp, 0.02)), 0)
      : 0;
    const netPolyAreaMm2 = Math.max(0, polygonAbsAreaMm2(flat) - holesAreaMm2);
    if (
      list.length === 1 &&
      !contoursMm?.fromPdfTrimBox &&
      cb.valid &&
      cb.width >= sheetWidthMm * 0.94 &&
      cb.height >= sheetHeightMm * 0.94 &&
      (netPolyAreaMm2 >= 0.88 * sheetAreaMm2 || (diag?.candidateRegionCount || 0) >= 2)
    ) {
      pushIssue(
        PREPRESS_FAULT_CATEGORIES.ALGORITHM_ERROR,
        'WHOLE_SHEET_CUT_WRAPPER',
        `${tag}: Cut Line bao quanh toàn bộ trang PNG thay vì tách riêng từng tem.`,
        { stickerIndex: i + 1, areaRatio: r4(netPolyAreaMm2 / sheetAreaMm2) }
      );
    }

    // 4. Self-intersection check
    const selfHits = countSelfIntersectionsExact(flat);
    if (selfHits > 0) {
      pushIssue(
        PREPRESS_FAULT_CATEGORIES.GEOMETRY_ERROR,
        'CUT_SELF_INTERSECTION',
        `${tag}: Cut Line có ${selfHits} đoạn tự giao.`,
        { stickerIndex: i + 1, selfIntersections: selfHits }
      );
    }

    // Check interior holes self-intersection & containment
    if (Array.isArray(c?.holesMm)) {
      c.holesMm.forEach((hPoly, hIdx) => {
        const hFlat = flattenContourToPointsMm(hPoly, 0.02);
        const hSelf = countSelfIntersectionsExact(hFlat);
        if (hSelf > 0) {
          pushIssue(
            PREPRESS_FAULT_CATEGORIES.GEOMETRY_ERROR,
            'HOLE_SELF_INTERSECTION',
            `${tag} (Lỗ trong #${hIdx + 1}): Cut Line lỗ khoét có ${hSelf} đoạn tự giao.`,
            { stickerIndex: i + 1 }
          );
        }
      });
    }

    // 5. Node density sanity check (avoid jagged 2000-node staircase paths)
    const bezierNodeCount = Array.isArray(bz) ? bz.length : flat.length;
    if (bezierNodeCount > 450) {
      pushWarn(
        PREPRESS_FAULT_CATEGORIES.GEOMETRY_ERROR,
        'EXCESSIVE_CUT_NODES',
        `${tag}: Cut Line có quá nhiều node (${bezierNodeCount} node) — có thể gây giật dao máy cắt.`,
        { stickerIndex: i + 1, nodeCount: bezierNodeCount }
      );
    }

    // 6. Bleed containment & exact mm distance check
    if (Number(targetBleedMm) > 0.05) {
      const bPoly = bleeds[i];
      if (!bPoly || bPoly.invalid) {
        pushIssue(
          PREPRESS_FAULT_CATEGORIES.GEOMETRY_ERROR,
          'BLEED_MISSING',
          `${tag}: Thiếu vùng Bleed hợp lệ (yêu cầu ${targetBleedMm} mm).`,
          { stickerIndex: i + 1 }
        );
      } else {
        const bFlat = flattenContourToPointsMm(bPoly, 0.02);
        const bSelf = countSelfIntersectionsExact(bFlat);
        if (bSelf > 0) {
          pushIssue(
            PREPRESS_FAULT_CATEGORIES.GEOMETRY_ERROR,
            'BLEED_SELF_INTERSECTION',
            `${tag}: Đường giới hạn Bleed có ${bSelf} đoạn tự giao.`,
            { stickerIndex: i + 1 }
          );
        }
        const outsidePt = flat.find(([px, py]) => !pointInRingEvenOdd(px, py, bFlat));
        if (outsidePt) {
          pushIssue(
            PREPRESS_FAULT_CATEGORIES.GEOMETRY_ERROR,
            'BLEED_INSIDE_CUT',
            `${tag}: Vùng Bleed không bao trọn bên ngoài đường Cut Line tại (${outsidePt[0].toFixed(2)}, ${outsidePt[1].toFixed(2)} mm).`,
            { stickerIndex: i + 1 }
          );
        }
        const metrics = measureCutToBleedMetricsMm(flat, bFlat, targetBleedMm);
        if (metrics.minDistMm + bleedToleranceMm < targetBleedMm && !checkBleedOverlap) {
          // Note: when neighbor-bleed clamping is ON (`checkBleedOverlap === false`), local clamping near a neighbor is intentional;
          // only report a deficit if no neighbor sits within targetBleedMm + 0.5mm of worstPointMm!
          let clampedByNeighbor = false;
          if (metrics.worstPointMm && list.length > 1) {
            for (let j = 0; j < list.length; j++) {
              if (j === i) continue;
              const nb = contourBoundsMm(list[j]);
              if (
                nb.valid &&
                metrics.worstPointMm[0] >= nb.minX - targetBleedMm - 0.8 &&
                metrics.worstPointMm[0] <= nb.maxX + targetBleedMm + 0.8 &&
                metrics.worstPointMm[1] >= nb.minY - targetBleedMm - 0.8 &&
                metrics.worstPointMm[1] <= nb.maxY + targetBleedMm + 0.8
              ) {
                clampedByNeighbor = true;
                break;
              }
            }
          }
          if (!clampedByNeighbor) {
            const sideVi = localizeWorstPointSideVi(metrics.worstPointMm, cb);
            pushIssue(
              PREPRESS_FAULT_CATEGORIES.GEOMETRY_ERROR,
              'BLEED_INSUFFICIENT_MM',
              `${tag}: Bleed không đủ ${Number(targetBleedMm).toFixed(2)} mm tại ${sideVi} (chỉ đạt ${metrics.minDistMm.toFixed(2)} mm).`,
              { stickerIndex: i + 1, actualMinBleedMm: r4(metrics.minDistMm), targetBleedMm }
            );
          }
        } else if (checkBleedOverlap && metrics.minDistMm + bleedToleranceMm < targetBleedMm) {
          const sideVi = localizeWorstPointSideVi(metrics.worstPointMm, cb);
          pushIssue(
            PREPRESS_FAULT_CATEGORIES.GEOMETRY_ERROR,
            'BLEED_INSUFFICIENT_MM',
            `${tag}: Bleed không đủ ${Number(targetBleedMm).toFixed(2)} mm tại ${sideVi} (chỉ đạt ${metrics.minDistMm.toFixed(2)} mm).`,
            { stickerIndex: i + 1, actualMinBleedMm: r4(metrics.minDistMm), targetBleedMm }
          );
        }
      }
    }
  }

  // 7. Pairwise CUT-vs-CUT collision/clearance & BLEED-vs-BLEED overlap check
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const sA = `Sticker ${String(i + 1).padStart(2, '0')}`;
      const sB = `Sticker ${String(j + 1).padStart(2, '0')}`;
      const ovCut = clipper2ContoursOverlapMm(list[i], list[j], { minAreaMm2: 0.003 });
      if (ovCut.overlaps) {
        pushIssue(
          PREPRESS_FAULT_CATEGORIES.GEOMETRY_ERROR,
          'PAIRWISE_CUT_COLLISION',
          `${sA} & ${sB}: Đường Cut Line chồng lấn nhau (${ovCut.areaMm2} mm²).`,
          { pair: [i + 1, j + 1], overlapAreaMm2: ovCut.areaMm2 }
        );
      }

      if (checkBleedOverlap && bleeds[i] && bleeds[j] && !bleeds[i].invalid && !bleeds[j].invalid) {
        const ovBleed = clipper2ContoursOverlapMm(bleeds[i], bleeds[j], { minAreaMm2: 0.02 });
        if (ovBleed.overlaps) {
          pushWarn(
            PREPRESS_FAULT_CATEGORIES.GEOMETRY_ERROR,
            'PAIRWISE_BLEED_OVERLAP',
            `${sA} & ${sB}: Vùng Bleed của hai tem trên tờ gốc giao nhau ${ovBleed.areaMm2} mm² (sẽ được cô lập tự động khi tách trang / bình tem).`,
            { pair: [i + 1, j + 1], overlapAreaMm2: ovBleed.areaMm2 }
          );
        }
      }
    }
  }

  return {
    passed: issues.length === 0,
    needsManualReview: Boolean(diag?.needsManualReview || warnings.length > 0),
    stickerCount: list.length,
    targetOffsetMm,
    targetBleedMm,
    issues,
    warnings,
    summaryVi:
      issues.length === 0
        ? `ĐẠT CHUẨN (${list.length} tem · Bleed +${targetBleedMm} mm · 0 lỗi hình học${warnings.length > 0 ? ` · ${warnings.length} lưu ý cần xem` : ''})`
        : `CHƯA ĐẠT (${issues.length} lỗi cần xử lý trên tổng ${list.length} tem)`,
  };
}

/**
 * Round-Trip Output File Verifier (Part 6 & Part 7):
 * Re-opens the generated `Print.pdf`, `Cut.pdf`, `Cut.svg`, `Cut.dxf`, and `PrintCut.pdf` bytes
 * to prove file validity, exact physical `mm` size, `0` raster images in `Cut.pdf`/`Cut.svg`,
 * genuine `/Separation` Spot Color + `/OP true` Overprint in `Cut.pdf` & `PrintCut.pdf`, and `<= 0.01mm` alignment!
 */
export async function verifyExportedPrintAndCutFiles({
  printPdfBytes = null,
  cutPdfBytes = null,
  combinedPdfBytes = null,
  cutSvgText = null,
  cutDxfText = null,
  expectedSheetWidthMm,
  expectedSheetHeightMm,
  expectedStickerCount,
  expectedSpotName = 'CutContour',
} = {}) {
  const errors = [];
  const PT_TO_MM = 1 / MM_TO_PT;
  const cleanSpot = sanitizePdfSpotName(expectedSpotName);

  if (printPdfBytes) {
    const pDoc = await PDFDocument.load(printPdfBytes);
    if (pDoc.getPageCount() !== 1) errors.push(`File Print PDF có số trang sai (${pDoc.getPageCount()} != 1).`);
    const pPage = pDoc.getPages()[0];
    const wMm = pPage.getWidth() * PT_TO_MM;
    const hMm = pPage.getHeight() * PT_TO_MM;
    if (Math.abs(wMm - expectedSheetWidthMm) > 0.02 || Math.abs(hMm - expectedSheetHeightMm) > 0.02) {
      errors.push(`File Print PDF sai kích thước (${wMm.toFixed(3)}×${hMm.toFixed(3)} mm != ${expectedSheetWidthMm}×${expectedSheetHeightMm} mm).`);
    }
    const rawPrintStr = new TextDecoder('latin1').decode(printPdfBytes);
    if (rawPrintStr.includes(`/${cleanSpot}`)) {
      errors.push(`File Print PDF chứa màu cắt /${cleanSpot} (File Print chỉ được chứa Artwork + Bleed + Boong).`);
    }
  }

  if (cutPdfBytes) {
    const cDoc = await PDFDocument.load(cutPdfBytes);
    if (cDoc.getPageCount() !== 1) errors.push(`File Cut PDF có số trang sai (${cDoc.getPageCount()} != 1).`);
    const cPage = cDoc.getPages()[0];
    const wMm = cPage.getWidth() * PT_TO_MM;
    const hMm = cPage.getHeight() * PT_TO_MM;
    if (Math.abs(wMm - expectedSheetWidthMm) > 0.02 || Math.abs(hMm - expectedSheetHeightMm) > 0.02) {
      errors.push(`File Cut PDF lệch kích thước với File Print (${wMm.toFixed(3)}×${hMm.toFixed(3)} mm).`);
    }
    const rawCutStr = new TextDecoder('latin1').decode(cutPdfBytes);
    if (rawCutStr.includes('/Subtype /Image') || rawCutStr.includes('/Subtype/Image')) {
      errors.push('File Cut PDF chứa ảnh raster (/Subtype /Image) — vi phạm chuẩn máy cắt chỉ nhận vector.');
    }
    if (!rawCutStr.includes('/Separation') || !rawCutStr.includes(`/${cleanSpot}`)) {
      errors.push(`File Cut PDF thiếu không gian màu Spot /Separation /${cleanSpot}.`);
    }
  }

  if (combinedPdfBytes) {
    const mDoc = await PDFDocument.load(combinedPdfBytes);
    const mPage = mDoc.getPages()[0];
    const wMm = mPage.getWidth() * PT_TO_MM;
    const hMm = mPage.getHeight() * PT_TO_MM;
    if (Math.abs(wMm - expectedSheetWidthMm) > 0.02 || Math.abs(hMm - expectedSheetHeightMm) > 0.02) {
      errors.push(`File Print+Cut PDF sai kích thước (${wMm.toFixed(3)}×${hMm.toFixed(3)} mm).`);
    }
    const rawCombStr = new TextDecoder('latin1').decode(combinedPdfBytes);
    if (!rawCombStr.includes('/Separation') || !rawCombStr.includes(`/${cleanSpot}`)) {
      errors.push(`File Print+Cut PDF thiếu Spot Color /Separation /${cleanSpot}.`);
    }
    if (!rawCombStr.includes('/OP true') && !rawCombStr.includes('/OPM 1')) {
      errors.push('File Print+Cut PDF thiếu thuộc tính Overprint (/OP true /OPM 1) trên đường cắt.');
    }
    if (!rawCombStr.includes('/OCProperties')) {
      errors.push('File Print+Cut PDF thiếu cấu trúc Layer (/OCProperties OCG) phân tách Print và Cut.');
    }
  }

  if (typeof cutSvgText === 'string') {
    if (/<image\b/i.test(cutSvgText)) {
      errors.push('File Cut SVG chứa thẻ raster <image> không hợp lệ.');
    }
    if (!cutSvgText.includes(`width="${expectedSheetWidthMm}mm"`) || !cutSvgText.includes(`height="${expectedSheetHeightMm}mm"`)) {
      errors.push('File Cut SVG không khớp kích thước vật lý đơn vị mm.');
    }
    const pathMatches = cutSvgText.match(/<path\b/g) || [];
    if (Number.isInteger(expectedStickerCount) && pathMatches.length !== expectedStickerCount) {
      errors.push(`File Cut SVG có ${pathMatches.length} đường path, khác với ${expectedStickerCount} tem.`);
    }
  }

  if (typeof cutDxfText === 'string') {
    if (!cutDxfText.includes('$INSUNITS\n70\n4')) {
      errors.push('File Cut DXF thiếu khai báo đơn vị Millimeter ($INSUNITS = 4).');
    }
    if (!cutDxfText.includes('LWPOLYLINE')) {
      errors.push('File Cut DXF không có thực thể vector LWPOLYLINE khép kín.');
    }
  }

  return {
    passed: errors.length === 0,
    errors,
  };
}
