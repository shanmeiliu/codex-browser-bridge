import net from "node:net";
import { endianness } from "node:os";
import { FrameDecoder, encodeFrame } from "./framing.mjs";
import { socketPath } from "./paths.mjs";

if (endianness() !== "LE")
  throw new Error("Only little-endian hosts are supported");
const socket = net.createConnection(socketPath());
const fromChrome = new FrameDecoder();
const fromBridge = new FrameDecoder();
let stopping = false;
function stop(message) {
  if (stopping) return;
  stopping = true;
  if (message) console.error(message);
  socket.destroy();
  process.stdin.destroy();
  process.exitCode = message ? 1 : 0;
}
socket.on("connect", () => {
  process.stdin.on("data", (chunk) => {
    try {
      for (const message of fromChrome.push(chunk))
        socket.write(encodeFrame(message));
    } catch {
      stop("Invalid browser message");
    }
  });
  process.stdin.on("end", () => stop());
  process.stdin.on("error", () => stop("Browser input failed"));
});
socket.on("data", (chunk) => {
  try {
    for (const message of fromBridge.push(chunk))
      process.stdout.write(encodeFrame(message));
  } catch {
    stop("Invalid bridge message");
  }
});
socket.on("error", () =>
  stop(
    "MCP bridge is not running. Start Codex with the browser MCP server, then reconnect.",
  ),
);
socket.on("close", () => stop());
process.stdout.on("error", () => stop());
