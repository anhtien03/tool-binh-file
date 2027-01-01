export const templatePage = Symbol('VDP page');

// Find pairs with matching nonempty artwork and one localized area of extra ink.
// A flat white sheet, a different design or a near-identical copy is ambiguous.
export function detectBlankPairs(pages) {
  const pairs = [];
  for (const [i, a] of pages.entries()) {
    for (let j = i + 1; j < pages.length; j++) {
      const b = pages[j];
      if (!a?.ink || !b?.ink || a.widthMm !== b.widthMm || a.heightMm !== b.heightMm) continue;
      let common = 0, changed = 0, extraA = 0, extraB = 0;
      for (let p = 0; p < a.ink.length; p++) {
        const x = a.ink[p], y = b.ink[p];
        if (x > 60 && y > 60 && Math.abs(x-y) < 28) common++;
        if (x > 40 && y > 40 && Math.abs(x-y) > 45) changed++;
        if (x-y > 65) extraA++;
        if (y-x > 65) extraB++;
      }
      const added = Math.max(extraA, extraB);
      const size = a.ink.length;
      if (changed > .14 * common || common < size * .025 || added < size * .003 || added > size * .32 ||
          Math.min(extraA, extraB) > added * .08) continue;
      pairs.push(extraA > extraB ? [j,i] : [i,j]);
    }
  }
  return pairs.filter(pair => pair.every(p => pairs.filter(other => other.includes(p)).length === 1));
}

export function sampleInk(canvas) {
  const c = document.createElement('canvas');
  c.width = 160;
  c.height = 100;
  const ctx = c.getContext('2d');
  ctx.drawImage(canvas, 0, 0, c.width, c.height);
  const { data } = ctx.getImageData(0, 0, c.width, c.height);
  return Uint8Array.from({length: c.width*c.height}, (_,i) =>
    255 - Math.min(data[4*i], data[4*i+1], data[4*i+2]));
}

export function planRanges(ranges, totalPages, source = null) {
  const rows = [], offsets = [], seen = new Map();
  const fail = error => ({rows: [], offsets: [], error});
  const values = new Map();
  if (source) {
    const key = source.headers.find(h => /^stt$/i.test(h)) ?? source.headers[0];
    for (const row of source.rows) {
      const value = String(row[key]).trim();
      if (!/^\d+$/.test(value)) return fail('Cột ' + key + ' cần chứa số thứ tự.');
      const number = Number(value);
      values.set(number, values.has(number) ? null : value);
    }
  }
  for (const {page, from, to} of ranges) {
    const a = Number(from), b = Number(to);
    if (!Number.isInteger(page) || page < 0 || page >= totalPages) return fail('Chọn lại trang phôi.');
    if (![from,to].every(v => /^\d{1,12}$/.test(v)) || b < a)
      return fail('Trang ' + (page+1) + ' cần khoảng số tăng dần, tối đa 12 chữ số.');
    if (rows.length + b-a+1 > 100000) return fail('Mỗi lần bình tối đa 100.000 số. Hãy chia nhỏ khoảng.');
    if (!seen.has(page)) seen.set(page, new Set());
    offsets.push(rows.length);
    for (let n = a; n <= b; n++) {
      const label = 'Trang ' + (page+1);
      if (seen.get(page).has(n) || (source && values.get(n) === null)) return fail(label + ' trùng số ' + n);
      if (source && !values.has(n)) return fail(label + ' thiếu số ' + n + ' trong dữ liệu.');
      seen.get(page).add(n);
      rows.push({ STT: values.get(n) ?? String(n).padStart(from.length, '0'), [templatePage]: page });
    }
  }
  return {rows, offsets, error: rows.length ? '' : 'Chọn ít nhất một phôi.'};
}

export function stackGrid(width, height, sheet, gap) {
  const g = Math.max(0, Number(gap) || 0);
  const across = (span,item) => Math.floor((span - 16 + g + 1e-7) / (item + g));
  const normal = {cols: across(sheet.width,width), rows: across(sheet.height,height)};
  const rotated = {cols: across(sheet.width,height), rows: across(sheet.height,width), rotated:true};
  return rotated.cols * rotated.rows > normal.cols * normal.rows ? rotated : normal;
}

// Count inserts per consecutive size run, just as drawCutAndStack does.
export function summarizeRanges(plan, info, sheet, gap, parts, book) {
  const groups = [];
  let sheets = 0, inserts = 0;
  for (const [i,row] of plan.rows.entries()) {
    const size = info?.pages[row[templatePage]];
    if (sheet && !size) return {groups:[], error:'Xem trang '+(row[templatePage]+1)+' để tải kích thước.'};
    const w = sheet ? size.exactWidth : 0, h = sheet ? size.exactHeight : 0;
    let run = groups.at(-1);
    if (!run || run.w!==w || run.h!==h) {
      const grid = sheet ? stackGrid(w,h,sheet,gap) : {cols:1,rows:1};
      const capacity = grid.cols * grid.rows;
      if (!capacity) return {groups:[],error:'Phôi vượt vùng in. Hãy đổi khổ giấy.'};
      run = {w,h,capacity,start:i,length:0};
      groups.push(run);
    }
    run.length++;
  }
  for (const run of groups) {
    run.depth = Math.ceil(run.length/run.capacity);
    sheets += run.depth*parts;
    if (book>0) inserts += Math.ceil(run.depth*parts/book);
  }
  return {groups,sheets,inserts,total:sheets+inserts};
}
