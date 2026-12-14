/**
 * Phase 2 Item 4 — VDP Pro
 * Verifies:
 *  - RFC-4180 CSV/TSV parsing (quoted commas, escaped quotes, multiline cells, BOM, Excel TSV paste)
 *  - parseExcelFile export & safe empty handling
 *  - renderVdpTemplate ({{stt}} with start/step/pad, {{HoTen}} Vietnamese UTF-8, case-insensitive fallback, combined templates)
 *  - encodeQrMatrix on long UTF-8 strings (>150 bytes, Version > 5) verifying no truncation and valid square 0/1 matrix
 *  - PrepressToolsStudio.jsx wiring (.xlsx accept, ISO 4-module quiet zone, VDP Cut & Stack, renderVdpTemplate, chunked loop)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  QR_QUIET_ZONE_MODULES,
  decodeTabularText,
  encodeQrMatrix,
  parseExcelFile,
  parseTabularData,
  renderVdpTemplate,
} from '../resources/js/engine/vdpEngine.js';

const ROOT = path.resolve(import.meta.dirname, '..');
test('Excel Unicode TXT preserves STT strings separately from the stt counter', () => {
  const bytes = Buffer.from('\uFEFFSTT\r\n001\r\n099\r\n304\r\n\r\n', 'utf16le');
  const { headers, rows } = parseTabularData(decodeTabularText(bytes));
  assert.deepEqual(headers, ['STT']);
  assert.deepEqual(rows.map(row => row.STT), ['001', '099', '304']);
  assert.equal(renderVdpTemplate('{{STT}} / {{stt}}', rows[0], 0), '001 / 1');
});
const STUDIO_PATH = path.join(ROOT, 'resources', 'js', 'components', 'PrepressToolsStudio.jsx');

test('parseTabularData handles RFC-4180 CSV (quoted commas, escaped quotes, multiline cells, UTF-8 BOM)', () => {
  const csv = [
    '\uFEFFMaThe,HoTen,DiaChi,GhiChu',
    'PK-001,"Nguyễn, Văn ""Ấn""","123 Lê Lợi, Q.1, TP.HCM","Giao giờ hành chính\nGọi trước 15 phút"',
    'PK-002,"Trần Thị Bình","45 Hai Bà Trưng, Hà Nội","Khách ""VIP"""',
  ].join('\r\n');

  const parsed = parseTabularData(csv);
  assert.deepEqual(parsed.headers, ['MaThe', 'HoTen', 'DiaChi', 'GhiChu']);
  assert.equal(parsed.rows.length, 2);

  assert.equal(parsed.rows[0].MaThe, 'PK-001');
  assert.equal(parsed.rows[0].HoTen, 'Nguyễn, Văn "Ấn"');
  assert.equal(parsed.rows[0].DiaChi, '123 Lê Lợi, Q.1, TP.HCM');
  assert.equal(parsed.rows[0].GhiChu, 'Giao giờ hành chính\nGọi trước 15 phút');

  assert.equal(parsed.rows[1].MaThe, 'PK-002');
  assert.equal(parsed.rows[1].HoTen, 'Trần Thị Bình');
  assert.equal(parsed.rows[1].GhiChu, 'Khách "VIP"');
});

test('parseTabularData supports Tab-separated Excel paste (TSV)', () => {
  const tsv = [
    'MaThe\tHoTen\tChucVu',
    'PK-101\tLê Hoàng Minh\tKỹ thuật Máy bế',
    'PK-102\tPhạm Quốc Cường\tĐiều hành Sản xuất',
  ].join('\n');

  const parsed = parseTabularData(tsv);
  assert.deepEqual(parsed.headers, ['MaThe', 'HoTen', 'ChucVu']);
  assert.equal(parsed.rows.length, 2);
  assert.equal(parsed.rows[0].MaThe, 'PK-101');
  assert.equal(parsed.rows[0].HoTen, 'Lê Hoàng Minh');
  assert.equal(parsed.rows[1].ChucVu, 'Điều hành Sản xuất');
});

test('parseExcelFile is exported and handles empty input gracefully', async () => {
  assert.equal(typeof parseExcelFile, 'function');
  const empty = await parseExcelFile(null);
  assert.deepEqual(empty, { headers: [], rows: [] });
});

test('renderVdpTemplate renders {{stt}} with start/step/pad, Vietnamese UTF-8 columns, and combined templates', () => {
  const row = {
    MaThe: 'PK-009',
    HoTen: 'Nguyễn Văn Ấn',
    ChucVu: 'Trưởng phòng Chế bản',
  };

  // Default 1-based {{stt}}
  assert.equal(renderVdpTemplate('{{stt}}', row, 0), '1');
  assert.equal(renderVdpTemplate('{{stt}}', row, 4), '5');

  // {{stt}} with custom start, step, pad
  assert.equal(renderVdpTemplate('No.{{stt}}', row, 0, { start: 10, step: 5, pad: 4 }), 'No.0010');
  assert.equal(renderVdpTemplate('No.{{stt}}', row, 3, { start: 10, step: 5, pad: 4 }), 'No.0025');

  // Vietnamese UTF-8 combined template + QR URL template
  assert.equal(
    renderVdpTemplate('{{stt}} - {{HoTen}} ({{ChucVu}})', row, 2, { pad: 3 }),
    '003 - Nguyễn Văn Ấn (Trưởng phòng Chế bản)'
  );
  assert.equal(
    renderVdpTemplate('https://printkit.vn/id/{{MaThe}}?stt={{stt}}', row, 0, { pad: 2 }),
    'https://printkit.vn/id/PK-009?stt=01'
  );

  // Case-insensitive trimmed fallback & missing column -> empty string
  assert.equal(renderVdpTemplate('{{ hoten }} - {{UnknownCol}}', row, 0), 'Nguyễn Văn Ấn - ');
});

test('encodeQrMatrix supports Versions 1-40 for long UTF-8 payloads (>150 bytes) without truncation', () => {
  const longUtf8 =
    'https://printkit.vn/verify?card=PK-2026-0001&holder=' +
    'Nguyễn Văn Ấn — Trưởng phòng Chế bản — Công ty In ấn Kỹ thuật số PrintKit Việt Nam — ' +
    'Địa chỉ: 123 Đường Lê Lợi, Quận 1, Thành phố Hồ Chí Minh';

  const byteLen = new TextEncoder().encode(longUtf8).byteLength;
  assert.ok(byteLen > 150, `Expected payload >150 UTF-8 bytes, got ${byteLen}`);

  const mat = encodeQrMatrix(longUtf8, { errorCorrectionLevel: 'M' });
  assert.ok(Array.isArray(mat), 'QR matrix must be a 2D array');
  const size = mat.length;
  // Version 5 is 37x37; >150 UTF-8 bytes at ECC-M requires Version >= 8 (size >= 49)
  assert.ok(size > 37, `Expected QR Version > 5 (size > 37), got ${size}x${size}`);
  assert.equal((size - 17) % 4, 0, `QR size ${size} must match 4*V + 17`);

  // Verify square matrix of strictly 0/1 values and valid 7x7 finder pattern at top-left
  for (let r = 0; r < size; r++) {
    assert.ok(Array.isArray(mat[r]), `Row ${r} must be a plain Array`);
    assert.equal(mat[r].length, size, `Row ${r} must have length ${size}`);
    for (let c = 0; c < size; c++) {
      assert.ok(mat[r][c] === 0 || mat[r][c] === 1, `Cell (${r},${c}) must be 0 or 1`);
    }
  }
  // Top-left finder outer border (row 0, cols 0..6) must all be dark (1)
  for (let c = 0; c < 7; c++) {
    assert.equal(mat[0][c], 1, `Finder border (0,${c}) should be 1`);
  }

  // Distinct payloads of similar length >106 bytes must NOT truncate to identical matrices
  const matA = encodeQrMatrix(longUtf8 + '&seq=AAA');
  const matB = encodeQrMatrix(longUtf8 + '&seq=ZZZ');
  const flatA = matA.flat().join('');
  const flatB = matB.flat().join('');
  assert.notEqual(flatA, flatB, 'Long payloads differing past byte 106 must produce distinct QR matrices');
});

test('QR_QUIET_ZONE_MODULES equals ISO standard 4 modules', () => {
  assert.equal(QR_QUIET_ZONE_MODULES, 4);
});

test('PrepressToolsStudio.jsx wires .xlsx import, 4-module QR quiet zone, VDP Cut & Stack, renderVdpTemplate, and chunked export', () => {
  const src = fs.readFileSync(STUDIO_PATH, 'utf8');
  assert.ok(src.includes('accept=".xlsx,.csv,.txt"'), 'VDP file input must accept .xlsx,.csv,.txt');
  assert.ok(src.includes('parseExcelFile'), 'PrepressToolsStudio.jsx must import and call parseExcelFile');
  assert.ok(src.includes('renderVdpTemplate'), 'PrepressToolsStudio.jsx must use renderVdpTemplate');
  assert.ok(src.includes('QR_QUIET_ZONE_MODULES'), 'PrepressToolsStudio.jsx must use 4-module QR_QUIET_ZONE_MODULES');
  assert.ok(src.includes('vdpCutAndStack'), 'PrepressToolsStudio.jsx must implement VDP Cut & Stack state');
  assert.ok(src.includes('Xếp theo chồng'), 'PrepressToolsStudio.jsx must display Cut & Stack (Xếp theo chồng) toggle');
  assert.ok(
    src.includes('new Promise((resolve) => setTimeout(resolve, 0))'),
    'PrepressToolsStudio.jsx must yield asynchronously during VDP PDF export'
  );
});
