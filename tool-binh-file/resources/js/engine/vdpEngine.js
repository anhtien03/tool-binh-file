/**
 * PrintKit Variable Data Printing (VDP) & Numbering Engine
 * - QR Code (ISO/IEC 18004 Versions 1-40, full UTF-8, mask scoring via `qrcode`)
 * - RFC-4180 CSV / TSV parser & `.xlsx` Excel parser (`read-excel-file/universal`)
 * - Template renderer (`{{stt}}` + `{{columnName}}` placeholders)
 * - Zero-dependency 1D Vector Barcode Encoder (Code 128B, EAN-13, Code 39)
 */
import QRCode from 'qrcode';
import { readSheet } from 'read-excel-file/universal';

export const QR_QUIET_ZONE_MODULES = 4;

/**
 * Encode text into a 2D QR Code module matrix (Array<Array<0 | 1>>).
 * Supports ISO/IEC 18004 Versions 1–40 with full UTF-8 and automatic mask scoring.
 *
 * @param {string} text
 * @param {{ errorCorrectionLevel?: 'L' | 'M' | 'Q' | 'H' }} [options]
 * @returns {number[][]}
 */
export function encodeQrMatrix(text, { errorCorrectionLevel = 'M' } = {}) {
  const payload = String(text ?? '') || ' ';
  let qr;
  try {
    qr = QRCode.create(payload, { errorCorrectionLevel });
  } catch (err) {
    if (errorCorrectionLevel !== 'L') {
      qr = QRCode.create(payload, { errorCorrectionLevel: 'L' });
    } else {
      throw err;
    }
  }

  const size = qr.modules.size;
  const matrix = new Array(size);
  for (let r = 0; r < size; r++) {
    const row = new Array(size);
    for (let c = 0; c < size; c++) {
      row[c] = qr.modules.get(r, c) ? 1 : 0;
    }
    matrix[r] = row;
  }
  return matrix;
}

/**
 * Detect whether a tabular text block is Tab-separated (pasted from Excel) or Comma-separated.
 */
function detectTabularDelimiter(text) {
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      if (inQuotes && text[i + 1] === '"') {
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (!inQuotes) {
      if (ch === '\t') return '\t';
      if (ch === '\n' || ch === '\r') break;
    }
  }
  return ',';
}

/**
 * RFC-4180 compliant delimited text parser supporting quoted fields containing
 * delimiters, escaped quotes (`""`), and multiline cells.
 */
function parseDelimitedRecords(text, delimiter) {
  const records = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  let i = 0;
  const len = text.length;

  while (i < len) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < len && text[i + 1] === '"') {
          field += '"';
          i += 2;
        } else {
          inQuotes = false;
          i += 1;
        }
      } else if (ch === '\r' && i + 1 < len && text[i + 1] === '\n') {
        field += '\n';
        i += 2;
      } else if (ch === '\r') {
        field += '\n';
        i += 1;
      } else {
        field += ch;
        i += 1;
      }
    } else if (ch === '"' && field.trim().length === 0) {
      field = '';
      inQuotes = true;
      i += 1;
    } else if (ch === delimiter) {
      row.push(field.trim());
      field = '';
      i += 1;
    } else if (ch === '\r' || ch === '\n') {
      row.push(field.trim());
      field = '';
      if (row.some((cell) => cell.length > 0)) {
        records.push(row);
      }
      row = [];
      if (ch === '\r' && i + 1 < len && text[i + 1] === '\n') {
        i += 2;
      } else {
        i += 1;
      }
    } else {
      field += ch;
      i += 1;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field.trim());
    if (row.some((cell) => cell.length > 0)) {
      records.push(row);
    }
  }

  return records;
}

function recordsToTabular(records) {
  if (!records || records.length === 0) return { headers: [], rows: [] };
  const headers = records[0].map((h, i) => String(h || '').trim() || `Cot_${i + 1}`);
  const rows = records.slice(1).map((vals) => {
    const obj = {};
    headers.forEach((h, i) => {
      obj[h] = vals[i] ?? '';
    });
    return obj;
  });
  return { headers, rows };
}

/**
 * Parse RFC-4180 CSV or Tab-separated (pasted from Excel) text into { headers, rows }.
 */
export function parseTabularData(rawText) {
  const cleaned = String(rawText || '').replace(/^\uFEFF/, '');
  if (!cleaned.trim()) return { headers: [], rows: [] };
  const delimiter = detectTabularDelimiter(cleaned);
  const records = parseDelimitedRecords(cleaned, delimiter);
  return recordsToTabular(records);
}

function formatExcelCell(cell) {
  if (cell === null || cell === undefined) return '';
  if (cell instanceof Date && !Number.isNaN(cell.getTime())) {
    return cell.toISOString().slice(0, 10);
  }
  return String(cell).trim();
}

/**
 * Parse an `.xlsx` File, Blob, ArrayBuffer, or Uint8Array/Buffer (first sheet)
 * into `{ headers, rows }` matching `parseTabularData`.
 *
 * @param {File | Blob | ArrayBuffer | ArrayBufferView} fileOrBuffer
 * @returns {Promise<{ headers: string[], rows: Record<string, string>[] }>}
 */
export async function parseExcelFile(fileOrBuffer) {
  if (!fileOrBuffer) return { headers: [], rows: [] };
  const rawRows = await readSheet(fileOrBuffer, 1);
  if (!Array.isArray(rawRows) || rawRows.length === 0) {
    return { headers: [], rows: [] };
  }

  const normalized = rawRows
    .map((r) => (Array.isArray(r) ? r.map(formatExcelCell) : []))
    .filter((r) => r.some((cell) => cell.length > 0));

  return recordsToTabular(normalized);
}

/**
 * Render a VDP template string containing `{{stt}}` and `{{columnName}}` placeholders.
 * - `{{stt}}` renders the 1-based row index with optional `{ start = 1, step = 1, pad = 0 }`.
 * - `{{columnName}}` resolves exact key first, then case-insensitive trimmed fallback.
 *
 * @param {string} template
 * @param {Record<string, any>} row
 * @param {number} [rowIndex=0]
 * @param {{ start?: number, step?: number, pad?: number }} [options]
 * @returns {string}
 */
export function renderVdpTemplate(template, row, rowIndex = 0, options = {}) {
  if (template === null || template === undefined) return '';
  const tpl = String(template);
  if (!tpl) return '';

  const start = Number.isFinite(Number(options.start)) ? Number(options.start) : 1;
  const step = Number.isFinite(Number(options.step)) ? Number(options.step) : 1;
  const pad = Math.max(0, parseInt(options.pad, 10) || 0);
  const safeRow = row && typeof row === 'object' ? row : {};

  // Precompute case-insensitive trimmed lookup map once per render
  let ciMap = null;
  const lookupColumn = (rawKey) => {
    const trimmedKey = rawKey.trim();
    if (!trimmedKey) return '';

    if (trimmedKey.toLowerCase() === 'stt') {
      const val = start + rowIndex * step;
      if (pad > 0) {
        const abs = String(Math.abs(val)).padStart(pad, '0');
        return val < 0 ? `-${abs}` : abs;
      }
      return String(val);
    }

    if (Object.prototype.hasOwnProperty.call(safeRow, trimmedKey)) {
      return String(safeRow[trimmedKey] ?? '');
    }

    if (!ciMap) {
      ciMap = new Map();
      for (const k of Object.keys(safeRow)) {
        const norm = k.trim().toLowerCase();
        if (!ciMap.has(norm)) ciMap.set(norm, safeRow[k]);
      }
    }

    const found = ciMap.get(trimmedKey.toLowerCase());
    return found === undefined || found === null ? '' : String(found);
  };

  return tpl.replace(/\{\{([^{}]+)\}\}/g, (_, key) => lookupColumn(key));
}

// --- Zero-dependency 1D Vector Barcode Encoder (Code 128B, EAN-13, Code 39) ---

// Standard ISO/IEC 15417 Code 128 bar/space width patterns (indices 0..106)
const CODE128_PATTERNS = [
  '212222','222122','222221','121223','121322','131222','122213','122312','132212','221213',
  '221312','231212','112232','122132','122231','113222','123122','123221','223211','221132',
  '221231','213212','223112','312131','311222','321122','321221','312212','322112','322211',
  '212123','212321','232121','111323','131123','131321','112313','132113','132311','211313',
  '231113','231311','112133','112331','132131','113123','113321','133121','313121','211331',
  '231131','213113','213311','213131','311123','311321','331121','312113','312311','332111',
  '314111','221411','431111','111224','111422','121124','121421','141122','141221','112214',
  '112412','122114','122411','142112','142211','241211','221114','413111','241112','134111',
  '111242','121142','121241','114212','124112','124211','411212','421112','421211','212141',
  '214121','412121','111143','111341','131141','114113','114311','411113','411311','113141',
  '114131','311141','411131','211412','211214','211232','2331112',
];

// Standard ISO/IEC 15420 EAN-13 tables
const EAN_L = ['0001101','0011001','0010011','0111101','0100011','0110001','0101111','0111011','0110111','0001011'];
const EAN_G = ['0100111','0110011','0011011','0100001','0011101','0111001','0000101','0010001','0001001','0010111'];
const EAN_R = ['1110010','1100110','1101100','1000010','1011100','1001110','1010000','1000100','1001000','1110100'];
const EAN_PARITY = ['LLLLLL','LLGLGG','LLGGLG','LLGGGL','LGLLGG','LGGLLG','LGGGLL','LGLGLG','LGLGGL','LGGLGL'];

// Standard ISO/IEC 16388 Code 39 patterns (n=narrow, w=wide; alternating bar/space)
const CODE39_MAP = {
  '0': 'nnnwwnwnn', '1': 'wnnwnnnnw', '2': 'nnwwnnnnw', '3': 'wnwwnnnnn', '4': 'nnnwwnnnw',
  '5': 'wnnwwnnnn', '6': 'nnwwwnnnn', '7': 'nnnwnnwnw', '8': 'wnnwnnwnn', '9': 'nnwwnnwnn',
  'A': 'wnnnnwnnw', 'B': 'nnwnnwnnw', 'C': 'wnwnnwnnn', 'D': 'nnnnwwnnw', 'E': 'wnnnwwnnn',
  'F': 'nnwnwwnnn', 'G': 'nnnnnwwnw', 'H': 'wnnnnwwnn', 'I': 'nnwnnwwnn', 'J': 'nnnnwwwnn',
  'K': 'wnnnnnnww', 'L': 'nnwnnnnww', 'M': 'wnwnnnnwn', 'N': 'nnnnwnnww', 'O': 'wnnnwnnwn',
  'P': 'nnwnwnnwn', 'Q': 'nnnnnnwww', 'R': 'wnnnnnwwn', 'S': 'nnwnnnwwn', 'T': 'nnnnwnwwn',
  'U': 'wwnnnnnnw', 'V': 'nwwnnnnnw', 'W': 'wwwnnnnnn', 'X': 'nwnnwnnnw', 'Y': 'wwnnwnnnn',
  'Z': 'nwwnwnnnn', '-': 'nwnnnnwnw', '.': 'wwnnnnwnn', ' ': 'nwwnnnwnn', '$': 'nwnwnwnnn',
  '/': 'nwnwnnnwn', '+': 'nwnnnwnwn', '%': 'nnnwnwnwn', '*': 'nwnnwnwnn',
};

function modulesToRuns(bits) {
  const runs = [];
  let i = 0;
  while (i < bits.length) {
    if (bits[i] === 1) {
      const start = i;
      while (i < bits.length && bits[i] === 1) i++;
      runs.push([start, i - start]);
    } else {
      i++;
    }
  }
  return { runs, totalCols: bits.length };
}

function encodeCode128B(raw) {
  const clean = String(raw || '0001')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\x20-\x7e]/g, '') || '0001';

  const codes = [104]; // Start Code B
  let checksum = 104;
  for (let i = 0; i < clean.length; i++) {
    const val = clean.charCodeAt(i) - 32;
    codes.push(val);
    checksum += val * (i + 1);
  }
  codes.push(checksum % 103);
  codes.push(106); // Stop

  const bits = [];
  for (const code of codes) {
    const pat = CODE128_PATTERNS[code];
    for (let i = 0; i < pat.length; i++) {
      const w = Number(pat[i]);
      const bit = i % 2 === 0 ? 1 : 0;
      for (let k = 0; k < w; k++) bits.push(bit);
    }
  }
  const { runs, totalCols } = modulesToRuns(bits);
  return { runs, totalCols, text: clean, symbology: 'code128' };
}

function encodeEan13(raw) {
  const digitsOnly = String(raw || '').replace(/\D/g, '');
  const base12 = (digitsOnly.length >= 12 ? digitsOnly.slice(0, 12) : digitsOnly.padStart(12, '0'));
  let sum = 0;
  for (let i = 0; i < 12; i++) {
    sum += Number(base12[i]) * (i % 2 === 0 ? 1 : 3);
  }
  const check = (10 - (sum % 10)) % 10;
  const full13 = base12 + String(check);

  const parity = EAN_PARITY[Number(full13[0])];
  let bitStr = '101'; // Left guard
  for (let i = 1; i <= 6; i++) {
    const d = Number(full13[i]);
    bitStr += parity[i - 1] === 'L' ? EAN_L[d] : EAN_G[d];
  }
  bitStr += '01010'; // Center guard
  for (let i = 7; i <= 12; i++) {
    bitStr += EAN_R[Number(full13[i])];
  }
  bitStr += '101'; // Right guard

  const bits = Array.from(bitStr, (c) => (c === '1' ? 1 : 0));
  const { runs, totalCols } = modulesToRuns(bits);
  return { runs, totalCols, text: full13, symbology: 'ean13' };
}

function encodeCode39(raw) {
  const clean = String(raw || '0001')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^0-9A-Z\-. $/+%]/g, '') || '0001';
  const wrapped = `*${clean}*`;
  const bits = [];
  for (let c = 0; c < wrapped.length; c++) {
    const pat = CODE39_MAP[wrapped[c]] || CODE39_MAP['0'];
    for (let i = 0; i < pat.length; i++) {
      const w = pat[i] === 'w' ? 2 : 1;
      const bit = i % 2 === 0 ? 1 : 0;
      for (let k = 0; k < w; k++) bits.push(bit);
    }
    if (c < wrapped.length - 1) bits.push(0); // inter-character narrow space
  }
  const { runs, totalCols } = modulesToRuns(bits);
  return { runs, totalCols, text: clean, symbology: 'code39' };
}

export function encodeBarcode1D(value, symbology = 'code128') {
  if (symbology === 'ean13') return encodeEan13(value);
  if (symbology === 'code39') return encodeCode39(value);
  return encodeCode128B(value);
}
