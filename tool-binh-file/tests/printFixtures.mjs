import zlib from 'node:zlib';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const scratch = mkdtempSync(join(tmpdir(), 'printkit-test-'));

// Synthetic 300 dpi sheets. Explicit paths always take precedence, even if invalid.
export function stickerPng(count) {
  const override = process.env['PRINTKIT_' + count + '_PNG'];
  if (override) return override;
  const cols = count === 20 ? 5 : 4;
  const width = cols * 360;
  const height = Math.ceil(count / cols) * 360;
  const rgba = Buffer.alloc(width * height * 4);
  for (let i = 0; i < count; i++) {
    const x = (i % cols) * 360 + 180;
    const y = Math.floor(i / cols) * 360 + 180;
    const size = i === 0 ? 260 : 204 + (i % 3) * 8;
    const color = Buffer.from(['168392ff', 'ab5120ff', '782359ff'][i % 3], 'hex');
    for (let row = y - size / 2; row < y + size / 2; row++) {
      const start = (row * width + x - size / 2) * 4;
      rgba.fill(color, start, start + size * 4);
    }
  }
  const file = join(scratch, 'synthetic-' + count + '.png');
  writeFileSync(file, encodePngRgba(width, height, rgba));
  console.info('Synthetic fixture:', file);
  return file;
}

// Pure-JS PNG RGBA encoder for synthetic asymmetric 2-sided test samples
function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c ^= bytes[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 4, 'ascii');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

export function encodePngRgba(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const raw = Buffer.alloc(height * (1 + width * 4));
  for (let y = 0; y < height; y++) {
    raw[y * (1 + width * 4)] = 0;
    Buffer.from(rgba.buffer, rgba.byteOffset + y * width * 4, width * 4).copy(raw, y * (1 + width * 4) + 1);
  }
  const idat = zlib.deflateSync(raw);
  return Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', Buffer.alloc(0))]);
}
