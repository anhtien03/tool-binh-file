// Keep the original 2 px sample grid, including across even band boundaries.
// Limit each temporary RGBA read to ~4 MiB (minimum two rows).
export function scanPreviewInk(ctx, width, height) {
  const rows = Math.max(2, 2 * Math.floor(4194304 / (8 * width)));
  let minX = width, minY = height, maxX = -1, maxY = -1;
  for (let top = 0; top < height; top += rows) {
    const count = Math.min(rows, height - top);
    const { data } = ctx.getImageData(0, top, width, count);
    for (let y = 0; y < count; y += 2) {
      for (let x = 0, i = y * width * 4; x < width; x += 2, i += 8) {
        if (data[i + 3] > 25 && (data[i] < 244 || data[i + 1] < 244 || data[i + 2] < 244)) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (top + y < minY) minY = top + y;
          maxY = top + y;
        }
      }
    }
  }
  return { minX, minY, maxX, maxY };
}
