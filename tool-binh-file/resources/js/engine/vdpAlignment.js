import fontkit from '@pdf-lib/fontkit';

const pt = 72 / 25.4;

// Compare aligned page renders. Project only added ink, then reject different
// baselines, isolated artwork and noise instead of treating the whole page as a number.
export function locateSerial(blank, sample, width, height, widthMm, heightMm) {
  const tops = new Int32Array(width).fill(height);
  const bottoms = new Int32Array(width).fill(-1);
  const counts = new Int32Array(width);
  const colors = [0,0,0];
  let count = 0;
  for (let y=0; y<height; y++) {
    for (let x=0; x<width; x++) {
      const i = (y*width+x)*4;
      if (Math.max(blank[i]-sample[i],blank[i+1]-sample[i+1],blank[i+2]-sample[i+2]) < 110) continue;
      counts[x]++;
      tops[x] = Math.min(tops[x],y);
      bottoms[x] = y;
      for (let c=0;c<3;c++) colors[c] += sample[i+c];
      count++;
    }
  }
  const letters = [];
  for (let x=0;x<width;x++) {
    if (counts[x] < Math.max(2,height*.004)) continue;
    let rect = letters.at(-1);
    if (!rect || x-rect.right > 2) {
      rect = {left:x, top:height, bottom:0};
      letters.push(rect);
    }
    rect.right=x+1;
    rect.top=Math.min(rect.top,tops[x]);
    rect.bottom=Math.max(rect.bottom,bottoms[x]+1);
  }
  const digits = letters.filter(r => r.right-r.left >= 3 && r.bottom-r.top >= height*.025);
  if (digits.length < 2 || digits.length > 12) return null;
  const top = Math.min(...digits.map(r=>r.top));
  const bottom = Math.max(...digits.map(r=>r.bottom));
  const h = bottom-top;
  if (digits.some((r,i) => r.bottom-r.top < .75*h || r.right-r.left > h*1.25 ||
    (i && r.left-digits[i-1].right > h*.8))) return null;
  const rgb = colors.map(c=>Math.round(c/count));
  const color = Math.max(...rgb)<65 ? '#000000' : '#' + rgb.map(c=>c.toString(16).padStart(2,'0')).join('');
  // A narrow final glyph after equal round digits is typically a 001-style sample.
  const widths = digits.map(r=>r.right-r.left);
  const endsInOne = widths.at(-1)<.68*widths[0] && widths.slice(0,-1).every(w=>Math.abs(w-widths[0])<.1*widths[0]);
  return {left:digits[0].left*widthMm/width, width:(digits.at(-1).right-digits[0].left)*widthMm/width, endsInOne,
    top:top*heightMm/height, height:h*heightMm/height, digits:digits.length, color};
}

export function fitSerial(box, face) {
  const glyph = face.glyphForCodePoint(48);
  const {minX,minY,maxY} = glyph.bbox;
  const unit = box.height/(maxY-minY);
  const fontSizePt = face.unitsPerEm*unit*pt;
  if (!(fontSizePt>=5 && fontSizePt<=300)) return null;
  const last = box.endsInOne ? face.glyphForCodePoint(49) : glyph;
  const measured = (box.digits-1)*glyph.advanceWidth+last.bbox.maxX-minX;
  const ratio = box.width/(measured*unit);
  const stretch = ratio >= .85 && ratio <= 1.15 ? ratio : 1;
  return {fontSizePt, stretch, xMm:box.left-minX*unit*stretch,
    yMm:box.top-(face.ascent-maxY)*unit, align:'left', maxWidthMm:0, color:box.color};
}

export function digitFace(bytes) {
  const face = fontkit.create(bytes);
  if (![...'0123456789'].every(c=>face.glyphForCodePoint(c.charCodeAt(0)).id))
    throw new Error('Font thiếu chữ số. Vui lòng chọn font khác.');
  return face;
}

export async function measurePair(pdf, pages, blank, sample) {
  const meta = pages[blank];
  const {exactWidth:w,exactHeight:h} = meta;
  const scale = 1800 / Math.max(w,h);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(w*scale);
  canvas.height = Math.round(h*scale);
  const ctx = canvas.getContext('2d',{willReadFrequently:true});
  async function pixels(i) {
    if (pdf) {
      const page = await pdf.getPage(i+1);
      const viewport = page.getViewport({scale:scale/pt});
      await page.render({canvasContext:ctx,viewport}).promise;
    } else {
      const image = new Image();
      image.src = pages[i].dataUrl;
      await image.decode();
      ctx.drawImage(image,0,0,canvas.width,canvas.height);
    }
    return ctx.getImageData(0,0,canvas.width,canvas.height).data;
  }
  return locateSerial(await pixels(blank),await pixels(sample),canvas.width,canvas.height,w,h);
}
