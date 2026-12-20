// Chrome native messaging: unsigned 32-bit little-endian length + UTF-8 JSON.
// Supported targets (Apple Silicon/x64 macOS and Linux x64) are little-endian.
export const MAX_FRAME = 256 * 1024;
export function encodeFrame(value) {
  const data = Buffer.from(JSON.stringify(value));
  if (data.length > MAX_FRAME) throw new Error("Message exceeds 256 KiB");
  const header = Buffer.alloc(4);
  header.writeUInt32LE(data.length);
  return Buffer.concat([header, data]);
}
export class FrameDecoder {
  #buffer = Buffer.alloc(0);
  push(chunk) {
    this.#buffer = Buffer.concat([this.#buffer, chunk]);
    const values = [];
    while (this.#buffer.length >= 4) {
      const length = this.#buffer.readUInt32LE();
      if (!length || length > MAX_FRAME)
        throw new Error("Invalid message length");
      if (this.#buffer.length < length + 4) break;
      const data = this.#buffer.subarray(4, length + 4);
      // Reject malformed UTF-8 rather than silently replacing characters.
      values.push(
        JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(data)),
      );
      this.#buffer = this.#buffer.subarray(length + 4);
    }
    return values;
  }
  finish() {
    if (this.#buffer.length) throw new Error("Truncated message");
  }
}
