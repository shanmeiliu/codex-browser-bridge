// Shared broker lives in Chrome's native host, not in a Codex conversation.
import net from "node:net";
import { randomUUID } from "node:crypto";
import { mkdir, lstat, chmod, unlink } from "node:fs/promises";
import { dirname } from "node:path";
import { FrameDecoder, encodeFrame, MAX_FRAME } from "./framing.mjs";
function sendPeer(peer, message) {
  if (peer.destroyed) return;
  const frame = encodeFrame(message);
  if (peer.writableLength + frame.length > MAX_FRAME * 2) {
    peer.destroy();
    return;
  }
  peer.write(frame);
}
const methods = new Set([
  "list",
  "read",
  "click",
  "fill",
  "startNotebookSession",
  "stopNotebookSession",
]);
export class Router {
  #server;
  #clients = new Map();
  #pending;
  #ready = false;
  constructor(path, sendBrowser, failBrowser, timeoutMs = 65_000) {
    Object.assign(this, { path, sendBrowser, failBrowser, timeoutMs });
  }
  #clientsChanged() {
    this.sendBrowser({
      event: "clients",
      version: 2,
      clientIds: [...this.#clients.keys()],
    });
  }
  async listen() {
    if (Buffer.byteLength(this.path) > 100)
      throw new Error("Bridge socket path exceeds 100 bytes");
    await mkdir(dirname(this.path), { recursive: true, mode: 0o700 });
    const dir = await lstat(dirname(this.path));
    if (
      !dir.isDirectory() ||
      dir.isSymbolicLink() ||
      dir.uid !== process.getuid()
    )
      throw new Error(
        "Bridge directory must be owned by this user and must not be a symlink",
      );
    await chmod(dirname(this.path), 0o700);
    const server = net.createServer((peer) => this.#attach(peer));
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(this.path, resolve);
    });
    this.#server = server;
    await chmod(this.path, 0o600);
    this.#clientsChanged();
  }
  #attach(peer) {
    if (this.#clients.size >= 8) {
      peer.destroy();
      return;
    }
    const clientId = randomUUID();
    this.#clients.set(clientId, peer);
    sendPeer(peer, { type: "welcome", version: 2, clientId });
    this.#clientsChanged();
    const parser = new FrameDecoder();
    peer.on("data", (chunk) => {
      try {
        for (const message of parser.push(chunk))
          this.#request(clientId, peer, message);
      } catch {
        peer.destroy();
      }
    });
    peer.on("error", () => {});
    peer.on("close", () => {
      this.#clients.delete(clientId);
      // Keep capacity occupied until the browser acknowledges cancellation.
      this.#clientsChanged();
    });
  }
  #request(clientId, peer, message) {
    if (peer.destroyed || !this.#clients.has(clientId)) return;
    if (!message || typeof message.id !== "string" || message.id.length > 100) {
      peer.destroy();
      return;
    }
    const reply = (ok, data) =>
      sendPeer(peer, {
        id: message.id,
        ok,
        ...(ok ? { result: data } : { error: data }),
      });
    if (message.method === "__status") {
      reply(true, { connected: this.#ready, clientId });
      return;
    }
    if (
      !methods.has(message.method) ||
      !message.params ||
      typeof message.params !== "object" ||
      Array.isArray(message.params)
    ) {
      reply(false, "Unsupported browser request");
      return;
    }
    if (!this.#ready) {
      reply(
        false,
        "Extension protocol not ready; reload the updated extension and reconnect",
      );
      return;
    }
    if (this.#pending) {
      reply(false, "Browser busy; another session has an active request");
      return;
    }
    const id = randomUUID();
    const timer = setTimeout(
      () =>
        this.failBrowser("Browser response timed out; reconnect the extension"),
      this.timeoutMs,
    );
    this.#pending = { id, clientId, peer, callerId: message.id, timer };
    this.sendBrowser({
      id,
      clientId,
      method: message.method,
      params: message.params,
    });
  }
  browserMessage(message) {
    if (message?.event === "ready") {
      if (message.version !== 2)
        throw new Error("Incompatible extension protocol");
      this.#ready = true;
      return;
    }
    if (message?.event === "disconnectClient") {
      this.#clients.get(message.clientId)?.destroy();
      return;
    }
    const current = this.#pending;
    if (!current || current.id !== message?.id) return;
    if (typeof message.ok !== "boolean")
      throw new Error("Invalid extension response");
    clearTimeout(current.timer);
    this.#pending = undefined;
    if (!current.peer.destroyed)
      sendPeer(current.peer, {
        id: current.callerId,
        ok: message.ok,
        ...(message.ok
          ? { result: message.result }
          : {
              error: String(message.error || "Browser operation failed").slice(
                0,
                500,
              ),
            }),
      });
  }
  async close() {
    if (this.#pending) clearTimeout(this.#pending.timer);
    this.#pending = undefined;
    for (const peer of this.#clients.values()) peer.destroy();
    if (!this.#server) return;
    const server = this.#server;
    this.#server = undefined;
    await new Promise((resolve) => server.close(resolve));
    await unlink(this.path).catch((error) => {
      if (error.code !== "ENOENT") throw error;
    });
  }
}
