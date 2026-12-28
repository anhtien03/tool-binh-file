// Share artwork between split SKUs. Keep binary data and canvas objects out of JSON.
export function archiveStickerPages(payload, assets) {
  if (!payload?.cleanArtworkBytes) return null;
  const names = new Map();
  function describe(page) {
    const bytes = page.cleanArtworkBytes;
    if (!bytes?.byteLength) throw new Error('Thiếu ảnh nguồn của trang tem.');
    if (!names.has(bytes)) {
      const name = names.size ? '__v1_page_' + names.size + '.png' : '__v1_clean_artwork.png';
      assets.push({name, bytes, mimeType:'image/png'});
      names.set(bytes, name);
    }
    return {
      artworkName: names.get(bytes), pageNum: page.pageNum, label: page.label,
      sourceSizeMm: page.sourceSizeMm, bleedOffsetMm: page.bleedOffsetMm ?? 2,
      contoursMm: page.contoursMm || [], flatBleedColors: page.flatBleedColors,
      contourProvenance: page.contourProvenance,
    };
  }
  return {
    ...describe(payload), sourceFileName: payload.sourceFileName,
    billingFeature: payload.billingFeature, preferredLayout: payload.preferredLayout,
    splitFromSingleSheet: payload.splitFromSingleSheet, multiShapeTrueNest: payload.multiShapeTrueNest,
    pages: payload.pages?.map(describe),
  };
}

async function decodeCanvas(bytes) {
  const url = URL.createObjectURL(new Blob([bytes], {type:'image/png'}));
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    canvas.getContext('2d').drawImage(img, 0, 0);
    return canvas;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function restoreStickerPages(meta, assets, decode = decodeCanvas) {
  const artwork = new Map();
  if (!meta) return { payload:null, artwork };
  async function restore(page) {
    const { artworkName = '__v1_clean_artwork.png', ...rest } = page;
    if (!artwork.has(artworkName)) {
      const bytes = assets.find(a => a.name === artworkName)?.bytes;
      if (!bytes?.byteLength) throw new Error('Dự án thiếu ảnh nguồn của trang tem.');
      artwork.set(artworkName, { cleanArtworkBytes: bytes, cleanArtworkCanvas: await decode(bytes) });
    }
    return { ...rest, ...artwork.get(artworkName) };
  }
  const payload = await restore(meta);
  if (Array.isArray(meta.pages)) {
    payload.pages = [];
    for (const page of meta.pages) payload.pages.push(await restore(page));
  }
  return {payload, artwork};
}
