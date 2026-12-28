// Native export expects a little-endian metadata size, UTF-8 metadata, then raw bytes.
// Only copy the supplied view, even for a subarray of a larger buffer.
export async function buildExportFrame(meta, bytes) {
  const offset = 4 + meta.byteLength;
  if (ArrayBuffer.isView(bytes) || bytes instanceof ArrayBuffer) {
    const source = ArrayBuffer.isView(bytes)
      ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
      : new Uint8Array(bytes);
    const frame = new Uint8Array(offset + source.byteLength);
    new DataView(frame.buffer).setUint32(0, meta.byteLength, true);
    frame.set(meta, 4);
    frame.set(source, offset);
    return frame.buffer;
  }
  // For a Blob, let the browser assemble the payload without first reading it into JS.
  const head = new ArrayBuffer(4);
  new DataView(head).setUint32(0, meta.byteLength, true);
  return new Blob([head, meta, bytes]).arrayBuffer();
}
