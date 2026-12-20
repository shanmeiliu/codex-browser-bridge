import test from "node:test";
import assert from "node:assert/strict";
import { FrameDecoder, encodeFrame, MAX_FRAME } from "../src/framing.mjs";

test("fragmented native messages and multiple frames retain Unicode and ordering", () => {
  const input = [
    { id: 1, text: "你好" },
    { id: 2, text: "sunny" },
  ];
  const data = Buffer.concat(input.map(encodeFrame));
  const parser = new FrameDecoder();
  const output = [];
  for (const byte of data) output.push(...parser.push(Buffer.of(byte)));
  parser.finish();
  assert.deepEqual(output, input);
});
test("rejects oversized, empty, malformed and truncated frames", () => {
  for (const size of [0, MAX_FRAME + 1]) {
    const header = Buffer.alloc(4);
    header.writeUInt32LE(size);
    assert.throws(() => new FrameDecoder().push(header), /Invalid/);
  }
  assert.throws(() => encodeFrame({ text: "x".repeat(MAX_FRAME) }), /exceeds/);
  const parser = new FrameDecoder();
  parser.push(encodeFrame({ ok: true }).subarray(0, 5));
  assert.throws(() => parser.finish(), /Truncated/);
  assert.throws(() => new FrameDecoder().push(Buffer.from([1, 0, 0, 0, 0xff])));
});
