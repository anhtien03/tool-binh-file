import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

// Same 8-page, 99-contour fixture used by the vector importer regression tests.
const candidates = [
  join(homedir(), 'Downloads', 'Decal sticker pdf.pdf'),
  'C:/Users/IT/Downloads/Decal sticker pdf.pdf',
  'C:/Users/IT/.gemini/antigravity/brain/323f46ad-d309-45d0-9d9c-48c83acf02a9/.user_uploaded/media_1795607803864_b438afea.pdf',
];
export const decalPdf = process.env.PRINTKIT_DECAL_PDF || candidates.find(p => existsSync(p)) || candidates[0];
