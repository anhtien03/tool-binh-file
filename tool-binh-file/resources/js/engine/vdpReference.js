import { PDFDocument, PDFName, decodePDFRawStream } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';

export function embedReference(doc, data) {
  doc.registerFontkit(fontkit);
  return doc.embedFont(data, { subset: true });
}

// Only infer styling when the sample has an unambiguous horizontal number.
export async function readNumberReference(file, pdfjs, size) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const task = pdfjs.getDocument({ data: bytes.slice() });
  try {
    const pdf = await task.promise;
    const page = await pdf.getPage(1);
    const view = page.getViewport({scale: 1});
    const mm = 25.4 / 72;
    if (page.rotate || Math.abs(view.width*mm-size.widthMm) > .1 || Math.abs(view.height*mm-size.heightMm) > .1)
      throw new Error('PDF đối chiếu cần cùng khổ, không xoay.');
    const numbers = (await page.getTextContent()).items.filter(item => /^\d+$/.test(item.str?.trim()));
    if (numbers.length !== 1 || numbers[0].transform[1] || numbers[0].transform[2])
      throw new Error('Cần đúng một cụm số dạng chữ nằm ngang ở trang đầu.');
    const [fontSizePt,,,sy,x,y] = numbers[0].transform;
    if (fontSizePt < 5 || fontSizePt > 300 || Math.abs(sy-fontSizePt) > .01)
      throw new Error('Cỡ chữ hoặc tỷ lệ chữ không phù hợp.');
    const src = await PDFDocument.load(bytes);
    const fonts = src.getPage(0).node.Resources().lookup(PDFName.of('Font'));
    const unsupported = new Error('Cần một font TrueType nhúng đủ 10 chữ số. Hãy nạp font và căn thủ công.');
    if (fonts?.keys().length !== 1) throw unsupported;
    const font = fonts.lookup(fonts.keys()[0]);
    const stream = font.lookup(PDFName.of('FontDescriptor'))?.lookup(PDFName.of('FontFile2'));
    if (!stream) throw unsupported;
    const data = decodePDFRawStream(stream).decode();
    const name = font.get(PDFName.of('BaseFont')).decodeText().replace(/^.*\+/, '');
    const embedded = await embedReference(await PDFDocument.create(), data);
    const chars = new Set(embedded.getCharacterSet());
    if (![...'0123456789'].every(c => chars.has(c.charCodeAt(0))) ||
        Math.abs(embedded.widthOfTextAtSize(numbers[0].str.trim(),fontSizePt)-numbers[0].width) > .5)
      throw unsupported;
    const face = fontkit.create(data);
    return { reference: {data, name, face}, fontSizePt, xMm: (x-page.view[0])*mm,
      yMm: (page.view[3]-y-fontSizePt * face.ascent / face.unitsPerEm)*mm };
  } finally {
    await task.destroy();
  }
}
