import { endianness } from "node:os";
import { FrameDecoder, encodeFrame, MAX_FRAME } from "./framing.mjs";
import { socketPath } from "./paths.mjs";
import { Router } from "./router.mjs";
if (endianness() !== "LE")
  throw new Error("Only little-endian hosts are supported");
const parser = new FrameDecoder();
let stopping = false;
const router = new Router(
  socketPath(),
  (message) => {
    if (stopping) return;
    const frame = encodeFrame(message);
    if (process.stdout.writableLength + frame.length > MAX_FRAME * 2) {
      void stop("Browser transport is not consuming messages; reconnect");
      return;
    }
    process.stdout.write(frame);
  },
  (message) => void stop(message),
);
async function stop(message) {
  if (stopping) return;
  stopping = true;
  if (message) console.error(message);
  process.stdin.destroy();
  await router.close();
  process.exitCode = message ? 1 : 0;
}
for (const signal of ["SIGINT", "SIGTERM"])
  process.once(signal, () => void stop());
process.stdout.on("error", () => void stop());
try {
  await router.listen();
  if (stopping) await router.close();
  else {
    process.stdin.on("data", (chunk) => {
      try {
        for (const message of parser.push(chunk))
          router.browserMessage(message);
      } catch {
        void stop("Invalid browser message");
      }
    });
    process.stdin.on("end", () => void stop());
    process.stdin.on("error", () => void stop("Browser input failed"));
  }
} catch (error) {
  await router.close();
  await stop(error.message);
}
