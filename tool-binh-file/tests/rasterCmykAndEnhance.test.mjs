import test from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, PDFName, PDFNumber, PDFRawStream, rgb } from 'pdf-lib';

import { COLOR_TARGET_MODES } from '../resources/js/engine/pdfColorEngine.js';
import {
  CMYK_PROFILES,
  rgbByteToPrintCmykBytes,
  convertRgbaBufferToCmykAndMask,
  embedCmykImageInPdfDoc,
  convertPdfColorAndImages,
  upscaleAndSharpenRgba2x,
} from '../resources/js/engine/rasterCmykAndEnhanceEngine.js';

test('CMYK-01: Pure black snaps to K100 (0,0,0,255), pure white to (0,0,0,0), and TAC <= 300% for all RGB colors', () => {
  // Pure black -> pure K100
  assert.deepEqual(rgbByteToPrintCmykBytes(0, 0, 0), [0, 0, 0, 255]);
  assert.deepEqual(rgbByteToPrintCmykBytes(12, 12, 12), [0, 0, 0, 255]);
  // Pure white -> 0 ink
  assert.deepEqual(rgbByteToPrintCmykBytes(255, 255, 255), [0, 0, 0, 0]);
  // Neutral gray -> K-only (C=M=Y=0)
  const gray = rgbByteToPrintCmykBytes(128, 128, 128);
  assert.equal(gray[0], 0);
  assert.equal(gray[1], 0);
  assert.equal(gray[2], 0);
  assert.ok(gray[3] > 100 && gray[3] < 160);

  // Sweep saturated & dark colors across FOGRA39 & JAPAN_COLOR -> TAC never exceeds profile limit
  for (const profileId of Object.keys(CMYK_PROFILES)) {
    const limitPct = CMYK_PROFILES[profileId].tacLimit * 100 + 1.5; // rounding tolerance
    for (let r = 0; r <= 255; r += 51) {
      for (let g = 0; g <= 255; g += 51) {
        for (let b = 0; b <= 255; b += 51) {
          const [c, m, y, k] = rgbByteToPrintCmykBytes(r, g, b, { profileId });
          const tacPct = ((c + m + y + k) / 255) * 100;
          assert.ok(
            tacPct <= limitPct,
            `[${profileId}] RGB(${r},${g},${b}) exceeded TAC ${limitPct}%: got ${tacPct.toFixed(1)}%`
          );
        }
      }
    }
  }
});

test('CMYK-02: embedCmykImageInPdfDoc writes real /DeviceCMYK XObject + /SMask for transparent RGBA PNGs', async () => {
  const rgba = new Uint8ClampedArray([
    255, 0, 0, 255,   // opaque red
    0, 0, 0, 255,     // opaque black -> K100
    0, 128, 255, 128, // semi-transparent blue
    255, 255, 255, 0, // fully transparent
  ]);
  const { cmykBytes, alphaBytes, hasTransparency } = convertRgbaBufferToCmykAndMask(rgba, 2, 2);
  assert.equal(hasTransparency, true);
  assert.equal(cmykBytes.length, 16);
  assert.equal(alphaBytes.length, 4);
  assert.equal(alphaBytes[3], 0);

  const doc = await PDFDocument.create();
  doc.addPage([100, 100]);
  const res = embedCmykImageInPdfDoc(doc, rgba, 2, 2, {
    targetMode: COLOR_TARGET_MODES.CMYK,
    profileId: 'FOGRA39',
    preservePureBlackK100: true,
  });
  assert.equal(res.colorSpace, 'DeviceCMYK');
  assert.ok(res.smaskRef, 'Transparent RGBA image must produce an /SMask XObject');

  const saved = await doc.save();
  const reloaded = await PDFDocument.load(saved);
  const imgObj = reloaded.context.lookup(res.imageRef);
  assert.ok(imgObj instanceof PDFRawStream);
  assert.equal(imgObj.dict.get(PDFName.of('ColorSpace')), PDFName.of('DeviceCMYK'));
  assert.ok(imgObj.dict.get(PDFName.of('SMask')), 'Reloaded PDF image must keep /SMask reference');
});

test('CMYK-03: convertPdfColorAndImages converts BOTH vector RGB and embedded DeviceRGB raster XObjects to DeviceCMYK', async () => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([200, 200]);
  // 1. Vector RGB rectangle
  page.drawRectangle({ x: 10, y: 10, width: 50, height: 50, color: rgb(0, 0, 0) });
  // 2. Embedded 2x2 Flate DeviceRGB raster XObject (simulating pdf-lib PNG embed)
  const rgbPixels = new Uint8Array([
    255, 0, 0,
    0, 255, 0,
    0, 0, 255,
    10, 10, 10,
  ]);
  const imgStream = doc.context.flateStream(rgbPixels, {
    Type: PDFName.of('XObject'),
    Subtype: PDFName.of('Image'),
    Width: PDFNumber.of(2),
    Height: PDFNumber.of(2),
    ColorSpace: PDFName.of('DeviceRGB'),
    BitsPerComponent: PDFNumber.of(8),
  });
  const imgRef = doc.context.register(imgStream);
  page.node.setXObject(PDFName.of('Im1'), imgRef);

  const srcBytes = await doc.save();
  const out = await convertPdfColorAndImages(srcBytes, {
    targetMode: COLOR_TARGET_MODES.CMYK,
    profileId: 'FOGRA39',
    preservePureBlackK100: true,
  });

  assert.equal(out.vectorConverted, true);
  assert.equal(out.convertedRasterCount, 1);

  const outDoc = await PDFDocument.load(out.pdfBytes);
  let foundDeviceCmykImage = false;
  let foundDeviceRgbImage = false;
  for (const [, obj] of outDoc.context.enumerateIndirectObjects()) {
    if (obj instanceof PDFRawStream && obj.dict.get(PDFName.of('Subtype')) === PDFName.of('Image')) {
      const cs = obj.dict.get(PDFName.of('ColorSpace'));
      if (cs === PDFName.of('DeviceCMYK')) foundDeviceCmykImage = true;
      if (cs === PDFName.of('DeviceRGB')) foundDeviceRgbImage = true;
    }
  }
  assert.equal(foundDeviceCmykImage, true, 'Embedded raster image must now be /DeviceCMYK');
  assert.equal(foundDeviceRgbImage, false, 'No /DeviceRGB raster image should remain');
});

test('CMYK-04: upscaleAndSharpenRgba2x doubles image dimensions cleanly and enhances edge contrast', () => {
  // 4x4 checkerboard/step edge (left half dark 40, right half bright 220)
  const srcW = 4;
  const srcH = 4;
  const rgba = new Uint8ClampedArray(srcW * srcH * 4);
  for (let y = 0; y < srcH; y++) {
    for (let x = 0; x < srcW; x++) {
      const i = (y * srcW + x) * 4;
      const v = x < 2 ? 40 : 220;
      rgba[i] = v;
      rgba[i + 1] = v;
      rgba[i + 2] = v;
      rgba[i + 3] = 255;
    }
  }

  const plain = upscaleAndSharpenRgba2x(rgba, srcW, srcH, { sharpenAmount: 0, threshold: 0 });
  const res = upscaleAndSharpenRgba2x(rgba, srcW, srcH, { sharpenAmount: 0.8, threshold: 4 });
  assert.equal(res.width, 8);
  assert.equal(res.height, 8);
  assert.equal(res.rgba.length, 8 * 8 * 4);
  const plainDelta = plain.rgba[(2 * 8 + 4) * 4] - plain.rgba[(2 * 8 + 3) * 4];
  const sharpDelta = res.rgba[(2 * 8 + 4) * 4] - res.rgba[(2 * 8 + 3) * 4];
  assert.ok(
    sharpDelta > plainDelta && sharpDelta >= 100,
    `Expected unsharp mask to boost step-edge contrast (${plainDelta} -> ${sharpDelta})`
  );
});

test('Missing TAC uses the selected profile and explicit limits still apply', () => {
  for (const { id, tacLimit } of Object.values(CMYK_PROFILES)) {
    const convert = tacLimitOverride => rgbByteToPrintCmykBytes(0, 0, 40, { profileId: id, tacLimitOverride });
    for (const value of [null, undefined, '', ' ', NaN]) assert.deepEqual(convert(value), convert(tacLimit));
    assert.notDeepEqual(convert(2.2), convert(tacLimit));
    assert.deepEqual(convert('2.2'), convert(2.2));
  }
});

test('Packed CMYK matches scalar conversion across runs and preserves late transparency', () => {
  const input = Uint8Array.of(0,0,40,254, 0,0,40,255, 0,0,40,0, 0,1,40,120, 0,0,40,255);
  for (const profileId of Object.keys(CMYK_PROFILES)) {
    const options = { profileId };
    const packed = convertRgbaBufferToCmykAndMask(input, 5, 1, options);
    assert.deepEqual([...packed.alphaBytes], [254,255,0,120,255]);
    for (let i = 0; i < 20; i += 4) {
      assert.deepEqual([...packed.cmykBytes.slice(i, i+4)], rgbByteToPrintCmykBytes(...input.slice(i, i+3), options));
    }
    assert.equal(convertRgbaBufferToCmykAndMask(input, 2, 1, options).alphaBytes, null);
  }
});
