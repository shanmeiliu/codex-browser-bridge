import net from "node:net";
import { randomUUID } from "node:crypto";
import { mkdir, lstat, chmod, unlink } from "node:fs/promises";
import { dirname } from "node:path";
import { FrameDecoder, encodeFrame } from "./framing.mjs";

export class Broker {
  #server;
  #peer;
  #pending;
  constructor(path, timeoutMs = 65_000) {
    this.path = path;
    this.timeoutMs = timeoutMs;
  }
  get connected() {
    return !!this.#peer && !this.#peer.destroyed;
  }
  async listen() {
    if (Buffer.byteLength(this.path) > 100)
      throw new Error(
        "Bridge socket path is too long; use a shorter BROWSER_BRIDGE_STATE_DIR",
      );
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
    // Never unlink another running bridge or guess whether an existing path is safe.
    // An unclean shutdown may require the user to remove a verified stale socket.
    this.#server = net.createServer((peer) => this.#attach(peer));
    try {
      await new Promise((resolve, reject) => {
        this.#server.once("error", reject);
        this.#server.listen(this.path, () => {
          this.#server.off("error", reject);
          resolve();
        });
      });
      await chmod(this.path, 0o600);
    } catch (error) {
      this.#server = undefined;
      throw new Error(`Cannot start bridge at ${this.path}: ${error.message}`);
    }
  }
  #attach(peer) {
    if (this.#peer) {
      peer.destroy();
      return;
    }
    this.#peer = peer;
    const decoder = new FrameDecoder();
    peer.on("data", (chunk) => {
      try {
        for (const message of decoder.push(chunk)) {
          const pending = this.#pending;
          if (!pending || message?.id !== pending.id) continue;
          if (typeof message.ok !== "boolean")
            throw new Error("Invalid extension response");
          this.#pending = undefined;
          pending.cleanup();
          if (message.ok) pending.resolve(message.result);
          else
            pending.reject(
              new Error(
                typeof message.error === "string"
                  ? message.error.slice(0, 500)
                  : "Browser operation failed",
              ),
            );
        }
      } catch {
        peer.destroy();
      }
    });
    peer.on("error", () => {});
    peer.on("close", () => {
      if (this.#peer !== peer) return;
      this.#peer = undefined;
      this.#fail(
        new Error("Browser disconnected; reconnect from the extension"),
      );
    });
  }
  #fail(error) {
    if (!this.#pending) return;
    const pending = this.#pending;
    this.#pending = undefined;
    pending.cleanup();
    pending.reject(error);
  }
  request(method, params = {}, signal) {
    if (!this.connected)
      return Promise.reject(
        new Error(
          "Browser not connected. Start this MCP server, then click Connect in the extension.",
        ),
      );
    if (this.#pending)
      return Promise.reject(
        new Error("Browser busy; only one request may be active"),
      );
    if (signal?.aborted) return Promise.reject(new Error("Request cancelled"));
    return new Promise((resolve, reject) => {
      const id = randomUUID();
      const abort = () => {
        // Disconnecting invalidates any pending approval in the extension too.
        this.#peer?.destroy();
        this.#fail(
          new Error("Request cancelled or timed out; reconnect the extension"),
        );
      };
      const timer = setTimeout(abort, this.timeoutMs);
      const cleanup = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
      };
      this.#pending = { id, resolve, reject, cleanup };
      signal?.addEventListener("abort", abort, { once: true });
      try {
        this.#peer.write(encodeFrame({ id, method, params }));
      } catch (error) {
        this.#fail(error);
      }
    });
  }
  async close() {
    this.#fail(new Error("Bridge shutting down"));
    this.#peer?.destroy();
    if (!this.#server) return;
    const server = this.#server;
    this.#server = undefined;
    await new Promise((resolve) => server.close(resolve));
    await unlink(this.path).catch((error) => {
      if (error.code !== "ENOENT") throw error;
    });
  }
}
