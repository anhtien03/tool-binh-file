import test from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, PDFName, PDFHexString } from 'pdf-lib';
import {
  LAYER_SCHEMES,
  registerOcgLayers,
  exportLayeredAiFiles,
  exportSopPrintAndCutPair,
} from '../resources/js/engine/layeredAiExporter.js';
import {
  SAFE_ZONE_CORNER_STYLES,
  GRAPHTEC_MARGIN_PRESETS,
  computeParametricMarkLayout,
} from '../resources/js/engine/parametricMarkGeometry.js';
import { generateStraightGridCutlines } from '../resources/js/engine/straightGridCutlineExtension.js';
import { LAYER_ROLES, MARK_COLOR_MODES } from '../resources/js/engine/machineCompatibilityProfiles.js';

function makePlan({
  widthMm = 320,
  heightMm = 430,
  markInsetMm = 10,
  markSizeMm = 10,
  placements = [],
  jobs = [],
} = {}) {
  return {
    checkpoint: {
      batchPlan: {
        impositionPlan: {
          productionProfile: { markInsetMm, markSizeMm },
          sheets: [
            {
              widthMm,
              heightMm,
              placements,
            },
          ],
        },
        productionOrderManifest: {
          bleedPolicy: {
            geometryStatus: 'GEOMETRY_SAFE',
            colorStatus: 'GEOMETRY_SAFE_COLOR_VERIFIED',
            cutGapMm: 2,
          },
        },
      },
    },
    jobs,
    uiParams: { bleedOutsetMm: 1.5 },
  };
}

async function makeDummyPrintPdfBytes(widthMm = 320, heightMm = 430) {
  const doc = await PDFDocument.create();
  const mmToPt = 72 / 25.4;
  const page = doc.addPage([widthMm * mmToPt, heightMm * mmToPt]);
  page.drawRectangle({ x: 40, y: 40, width: 80, height: 60 });
  return doc.save();
}

function inspectOcgStructure(pdfDoc) {
  const ctx = pdfDoc.context;
  const ocProps = pdfDoc.catalog.lookup(PDFName.of('OCProperties'));
  assert.ok(ocProps, 'PDF catalog must contain /OCProperties');

  const dConfig = ocProps.lookup(PDFName.of('D'));
  assert.ok(dConfig, '/OCProperties must contain default config /D');

  const resolveRefNames = (arrObj) => {
    if (!arrObj) return [];
    const out = [];
    for (let i = 0; i < arrObj.size(); i++) {
      const ref = arrObj.get(i);
      const dict = ctx.lookup(ref);
      const nameObj = dict.lookup(PDFName.of('Name'));
      out.push(nameObj.decodeText());
    }
    return out;
  };

  const ocgsArr = ocProps.lookup(PDFName.of('OCGs'));
  const orderArr = dConfig.lookup(PDFName.of('Order'));
  const onArr = dConfig.lookup(PDFName.of('ON'));
  const offArr = dConfig.lookup(PDFName.of('OFF'));
  const lockedArr = dConfig.lookup(PDFName.of('Locked'));

  const usageByName = {};
  const nameObjByLayer = {};
  for (let i = 0; i < ocgsArr.size(); i++) {
    const dict = ctx.lookup(ocgsArr.get(i));
    const nameObj = dict.lookup(PDFName.of('Name'));
    const decoded = nameObj.decodeText();
    nameObjByLayer[decoded] = nameObj;
    const usage = dict.lookup(PDFName.of('Usage'));
    if (usage) {
      const printDict = usage.lookup(PDFName.of('Print'));
      const viewDict = usage.lookup(PDFName.of('View'));
      usageByName[decoded] = {
        printState: printDict?.lookup(PDFName.of('PrintState'))?.asString() ?? null,
        viewState: viewDict?.lookup(PDFName.of('ViewState'))?.asString() ?? null,
      };
    } else {
      usageByName[decoded] = null;
    }
  }

  return {
    ocgNames: resolveRefNames(ocgsArr),
    orderNames: resolveRefNames(orderArr),
    onNames: resolveRefNames(onArr),
    offNames: resolveRefNames(offArr),
    lockedNames: resolveRefNames(lockedArr),
    hasOffArray: Boolean(offArr),
    hasLockedArray: Boolean(lockedArr),
    usageByName,
    nameObjByLayer,
  };
}

test('SOP-01: Graphtec VN exportSopPrintAndCutPair produces 5-layer Print .pdf (Khuon Be & Vung In OFF + Locked) and 3-layer Cut .ai (Noi dung & Vung In deleted, Khuon Be ON)', async () => {
  const layout = computeParametricMarkLayout({
    sheetWidthMm: 320,
    sheetHeightMm: 430,
    profileId: 'graphtec_arms_t2',
    marginPreset: GRAPHTEC_MARGIN_PRESETS.COMPACT_ECONOMY,
    cornerStyle: SAFE_ZONE_CORNER_STYLES.CHAMFER_45,
  });

  const grid = generateStraightGridCutlines({
    originXmm: 30,
    originYmm: 35,
    cols: 3,
    rows: 2,
    cellWmm: 60,
    cellHmm: 50,
    overcutMm: 1.5,
  });

  const printPdfBytes = await makeDummyPrintPdfBytes(320, 430);
  const plan = makePlan({ widthMm: 320, heightMm: 430, markInsetMm: 10, markSizeMm: 10 });

  const pair = await exportSopPrintAndCutPair({
    v1PlanState: plan,
    printPdfBytes,
    layerScheme: LAYER_SCHEMES.GRAPHTEC_VN,
    pontType: 'graphtecType2',
    markColorMode: MARK_COLOR_MODES.HIGH_CONTRAST_RED_ON_BLACK,
    straightGridCutlines: grid,
    safePolygonMm: layout.safePolygonMm,
    baseFileName: 'TemXiBac',
  });

  assert.equal(pair.layerScheme, 'graphtec_vn');
  assert.equal(pair.printFiles.length, 1);
  assert.equal(pair.cutFiles.length, 1);

  // 1. Verify Print .pdf (SOP: "Tắt layer khuon be và layer vung in – save file định dạng PDF còn giữ layer")
  const pf = pair.printFiles[0];
  assert.equal(pf.fileName, 'File_In_Graphtec_TemXiBac_TRANG_1.pdf');
  assert.equal(pf.exportMode, 'print_layered_pdf');
  assert.deepEqual(pf.layers, ['SA info 0 0', 'SA regmark', 'Khuon Be', 'Noi dung', 'Vung In']);

  const printDoc = await PDFDocument.load(pf.bytes);
  const printOcg = inspectOcgStructure(printDoc);
  assert.deepEqual(printOcg.orderNames, ['SA info 0 0', 'SA regmark', 'Khuon Be', 'Noi dung', 'Vung In']);
  assert.deepEqual(printOcg.onNames, ['SA info 0 0', 'SA regmark', 'Noi dung']);
  assert.deepEqual(printOcg.offNames, ['Khuon Be', 'Vung In']);
  assert.deepEqual(printOcg.lockedNames, ['SA info 0 0', 'SA regmark', 'Vung In']);
  assert.deepEqual(printOcg.usageByName['Khuon Be'], { printState: '/OFF', viewState: '/OFF' });
  assert.deepEqual(printOcg.usageByName['Vung In'], { printState: '/OFF', viewState: '/OFF' });

  const rawPrint = Buffer.from(pf.bytes).toString('latin1');
  assert.ok(rawPrint.includes('/XObj_DesignPage Do'), 'Print .pdf must embed artwork XObject in Noi dung');
  assert.ok(rawPrint.includes('/CS_CutContour CS'), 'Print .pdf retains Spot CutContour in OFF Khuon Be layer');
  assert.ok(rawPrint.includes('0 1 1 0 K'), 'High-contrast Red-on-Black marks rendered in SA regmark');
  assert.ok(!/\/Contents\s*\[\s*<</.test(rawPrint), '/Contents array must contain only indirect PDFRefs');

  // 2. Verify Cut .ai (SOP: "Xóa layer noi dung và layer vung in, bật layer khuon be")
  const cf = pair.cutFiles[0];
  assert.equal(cf.fileName, 'File_KhuonBe_Graphtec_TemXiBac_TRANG_1.ai');
  assert.equal(cf.exportMode, 'cut_only');
  assert.equal(cf.hasSpotCutContour, true);
  assert.equal(cf.hasVungInLayer, false);
  assert.deepEqual(cf.layers, ['SA info 0 0', 'SA regmark', 'Khuon Be']);

  const cutDoc = await PDFDocument.load(cf.bytes);
  const cutOcg = inspectOcgStructure(cutDoc);
  assert.deepEqual(cutOcg.orderNames, ['SA info 0 0', 'SA regmark', 'Khuon Be']);
  assert.deepEqual(cutOcg.onNames, ['SA info 0 0', 'SA regmark', 'Khuon Be']);
  assert.equal(cutOcg.hasOffArray, false, 'Khuon Be must be ON (/OFF omitted) in Cut .ai');
  assert.deepEqual(cutOcg.lockedNames, ['SA info 0 0', 'SA regmark']);
  assert.ok(!cutOcg.ocgNames.includes('Noi dung'), 'Noi dung must be deleted from Cut .ai');
  assert.ok(!cutOcg.ocgNames.includes('Vung In'), 'Vung In must be deleted from Cut .ai');

  const rawCut = Buffer.from(cf.bytes).toString('latin1');
  assert.ok(!rawCut.includes('/XObj_DesignPage Do'), 'Cut .ai must NOT embed design artwork');
  assert.ok(rawCut.includes('/CS_CutContour CS'), 'Cut .ai must stroke Khuon Be with Spot CutContour');
});

test('SOP-02: Avitech VN exportSopPrintAndCutPair serializes UTF-16BE Vietnamese layer names (Bon, khuôn bế, NỘI DUNG), turns khuôn bế OFF in Print .pdf, deletes NỘI DUNG in Cut .ai, and renders 2 orientation dots ..┘', async () => {
  const printPdfBytes = await makeDummyPrintPdfBytes(320, 430);
  const grid = generateStraightGridCutlines({
    originXmm: 20,
    originYmm: 20,
    cols: 2,
    rows: 2,
    cellWmm: 50,
    cellHmm: 40,
    overcutMm: 1.5,
  });

  const plan = makePlan({ widthMm: 320, heightMm: 430, markInsetMm: 8, markSizeMm: 5 });

  const pair = await exportSopPrintAndCutPair({
    v1PlanState: plan,
    printPdfBytes,
    layerScheme: LAYER_SCHEMES.AVITECH_VN,
    pontType: 'graphtec',
    markStrokeMm: 0.40,
    orientationDotsCount: 2,
    straightGridCutlines: grid,
    baseFileName: 'DecalGiay_Avitech',
  });

  assert.equal(pair.layerScheme, 'avitech_vn');
  assert.equal(pair.printFiles.length, 1);
  assert.equal(pair.cutFiles.length, 1);

  // 1. Verify Print .pdf (SOP: "Tắt layer để khuôn bế – save file định dạng PDF còn giữ layer")
  const pf = pair.printFiles[0];
  assert.equal(pf.fileName, 'File_In_Avitech_DecalGiay_Avitech_TRANG_1.pdf');
  assert.deepEqual(pf.layers, ['Bon', 'khuôn bế', 'NỘI DUNG']);
  assert.equal(pf.orientationDotsCount, 2);

  const printDoc = await PDFDocument.load(pf.bytes);
  const printOcg = inspectOcgStructure(printDoc);
  assert.deepEqual(printOcg.orderNames, ['Bon', 'khuôn bế', 'NỘI DUNG']);
  assert.deepEqual(printOcg.onNames, ['Bon', 'NỘI DUNG']);
  assert.deepEqual(printOcg.offNames, ['khuôn bế']);
  assert.deepEqual(printOcg.lockedNames, ['Bon']);
  assert.deepEqual(printOcg.usageByName['khuôn bế'], { printState: '/OFF', viewState: '/OFF' });

  // Verify UTF-16BE BOM hex serialization for Vietnamese OCG names
  assert.ok(printOcg.nameObjByLayer['khuôn bế'] instanceof PDFHexString);
  assert.ok(printOcg.nameObjByLayer['NỘI DUNG'] instanceof PDFHexString);
  assert.ok(printOcg.nameObjByLayer['khuôn bế'].asString().toUpperCase().startsWith('FEFF'));
  assert.ok(printOcg.nameObjByLayer['NỘI DUNG'].asString().toUpperCase().startsWith('FEFF'));

  const rawPrint = Buffer.from(pf.bytes).toString('latin1');
  // 0.40 mm stroke = 1.1339 pt with Butt Cap (0 J)
  assert.ok(rawPrint.includes('1.1339 w'), 'Avitech Bon L-marks use 0.40mm (1.1339pt) stroke');
  assert.ok(rawPrint.includes('0 J'), 'Avitech Bon L-marks & dashes use Butt Cap (0 J)');
  // 2 horizontal orientation dashes ..┘ (0.50 x 0.40 mm) at BR cx=312 -> [304.5, 305.0] & [302.0, 302.5] mm
  const mmToPt = 72 / 25.4;
  const cyPt = (8 * mmToPt).toFixed(4);
  const d0Line = `${(305.0 * mmToPt).toFixed(4)} ${cyPt} m ${(304.5 * mmToPt).toFixed(4)} ${cyPt} l S`;
  const d1Line = `${(302.5 * mmToPt).toFixed(4)} ${cyPt} m ${(302.0 * mmToPt).toFixed(4)} ${cyPt} l S`;
  assert.ok(rawPrint.includes(d0Line) && rawPrint.includes(d1Line), 'Must render exact 2 orientation dashes (..┘)');

  // 2. Verify Cut .ai (SOP: "Xóa layer để nội dung, bật layer khuôn bế")
  const cf = pair.cutFiles[0];
  assert.equal(cf.fileName, 'File_KhuonBe_Avitech_DecalGiay_Avitech_TRANG_1.ai');
  assert.deepEqual(cf.layers, ['Bon', 'khuôn bế']);
  assert.equal(cf.hasSpotCutContour, true);
  assert.equal(cf.orientationDotsCount, 2);

  const cutDoc = await PDFDocument.load(cf.bytes);
  const cutOcg = inspectOcgStructure(cutDoc);
  assert.deepEqual(cutOcg.orderNames, ['Bon', 'khuôn bế']);
  assert.deepEqual(cutOcg.onNames, ['Bon', 'khuôn bế']);
  assert.equal(cutOcg.hasOffArray, false, 'khuôn bế must be ON in Cut .ai');
  assert.deepEqual(cutOcg.lockedNames, ['Bon']);
  assert.ok(!cutOcg.ocgNames.includes('NỘI DUNG'), 'NỘI DUNG must be deleted from Cut .ai');

  const rawCut = Buffer.from(cf.bytes).toString('latin1');
  assert.ok(!rawCut.includes('/XObj_DesignPage Do'), 'Cut .ai must NOT embed design artwork');
  assert.ok(rawCut.includes('/CS_CutContour CS'), 'Cut .ai must include Spot CutContour');
  assert.ok(rawCut.includes(d0Line) && rawCut.includes(d1Line), 'Cut .ai Bon layer retains 2 orientation dashes (..┘)');
});

test('SOP-03: registerOcgLayers /Locked array, graphtec_vn without safePolygonMm, and strict default backward compatibility', async () => {
  const plan = makePlan({ widthMm: 320, heightMm: 330, markInsetMm: 10, markSizeMm: 10 });

  // 1. graphtec_vn without safePolygonMm omits Vung In cleanly (4 layers) and uses .pdf extension in print_layered_pdf
  const gtNoPoly = await exportLayeredAiFiles({
    v1PlanState: plan,
    layerScheme: 'graphtec_vn',
    exportMode: 'print_layered_pdf',
    pontType: 'graphtecType2',
    baseFileName: 'NoPoly',
  });
  assert.equal(gtNoPoly[0].fileName, 'File_In_NoPoly_TRANG_1.pdf');
  assert.deepEqual(gtNoPoly[0].layers, ['SA info 0 0', 'SA regmark', 'Khuon Be', 'Noi dung']);
  const docNoPoly = await PDFDocument.load(gtNoPoly[0].bytes);
  const ocgNoPoly = inspectOcgStructure(docNoPoly);
  assert.deepEqual(ocgNoPoly.offNames, ['Khuon Be']);
  assert.deepEqual(ocgNoPoly.lockedNames, ['SA info 0 0', 'SA regmark']);

  // 2. Default scheme backward compatibility: no /Locked array unless lockedLayerNames passed
  const defFull = await exportLayeredAiFiles({
    v1PlanState: plan,
    pontType: 'graphtecType2',
    baseFileName: 'LegacyDefault',
  });
  assert.equal(defFull[0].fileName, 'PrintKitV1_KhuonBe_LegacyDefault_TRANG_1.ai');
  assert.deepEqual(defFull[0].layers, [
    LAYER_ROLES.REGMARK,
    LAYER_ROLES.CUTLINE,
    LAYER_ROLES.CREASE,
    LAYER_ROLES.DESIGN,
  ]);
  const docDef = await PDFDocument.load(defFull[0].bytes);
  const ocgDef = inspectOcgStructure(docDef);
  assert.equal(ocgDef.hasLockedArray, false);
  assert.equal(ocgDef.hasOffArray, false);

  // 3. Direct registerOcgLayers unit check with Unicode + offLayerNames + lockedLayerNames
  const directDoc = await PDFDocument.create();
  const directPage = directDoc.addPage([200, 200]);
  const tags = registerOcgLayers(
    directDoc,
    directPage,
    ['Bon', 'khuôn bế', 'NỘI DUNG'],
    ['khuôn bế'],
    ['Bon']
  );
  assert.deepEqual(tags, { Bon: 'OC_0', 'khuôn bế': 'OC_1', 'NỘI DUNG': 'OC_2' });
  const reloadedDirect = await PDFDocument.load(await directDoc.save());
  const ocgDirect = inspectOcgStructure(reloadedDirect);
  assert.deepEqual(ocgDirect.orderNames, ['Bon', 'khuôn bế', 'NỘI DUNG']);
  assert.deepEqual(ocgDirect.offNames, ['khuôn bế']);
  assert.deepEqual(ocgDirect.lockedNames, ['Bon']);
});
