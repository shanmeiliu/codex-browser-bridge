// One MCP process is one client. Chrome's native host owns the shared socket.
import net from "node:net";
import { randomUUID } from "node:crypto";
import { FrameDecoder, encodeFrame } from "./framing.mjs";

export class Broker {
  #peer;
  #pending;
  #connecting;
  clientId;
  constructor(path, timeoutMs = 65_000) {
    Object.assign(this, { path, timeoutMs });
  }
  async #connect() {
    if (this.#peer && !this.#peer.destroyed && this.clientId) return;
    if (this.#connecting) return this.#connecting;
    this.#connecting = new Promise((resolve, reject) => {
      const peer = net.createConnection(this.path);
      this.#peer = peer;
      const parser = new FrameDecoder();
      let ready = false;
      const timer = setTimeout(() => peer.destroy(), 3000);
      peer.on("data", (chunk) => {
        try {
          for (const message of parser.push(chunk)) {
            if (!ready) {
              if (
                message.type !== "welcome" ||
                message.version !== 2 ||
                !/^[a-f0-9-]{36}$/.test(message.clientId)
              )
                throw new Error(
                  "Incompatible bridge; update and reconnect the extension",
                );
              ready = true;
              this.clientId = message.clientId;
              clearTimeout(timer);
              resolve();
            } else if (this.#pending?.id === message.id) {
              if (typeof message.ok !== "boolean")
                throw new Error("Invalid broker reply");
              const pending = this.#pending;
              this.#pending = undefined;
              pending.cleanup();
              if (message.ok) pending.resolve(message.result);
              else
                pending.reject(
                  new Error(
                    String(message.error || "Browser operation failed").slice(
                      0,
                      500,
                    ),
                  ),
                );
            }
          }
        } catch (error) {
          peer.destroy(error);
        }
      });
      peer.on("error", () => {});
      peer.on("close", () => {
        clearTimeout(timer);
        if (this.#peer === peer) {
          this.#peer = undefined;
          this.clientId = undefined;
          this.#fail(
            new Error("Browser disconnected; connect the extension and retry"),
          );
        }
        if (!ready)
          reject(
            new Error(
              "Browser not connected. Click Connect in the extension, then call browser_status.",
            ),
          );
      });
    }).finally(() => {
      this.#connecting = undefined;
    });
    return this.#connecting;
  }
  #fail(error) {
    const pending = this.#pending;
    this.#pending = undefined;
    if (pending) {
      pending.cleanup();
      pending.reject(error);
    }
  }
  async status() {
    try {
      return await this.request("__status");
    } catch {
      return { connected: false, clientId: null };
    }
  }
  async request(method, params = {}, signal) {
    if (this.#pending || this.#connecting)
      throw new Error(
        "Browser busy; only one request per client may be active",
      );
    if (signal?.aborted) throw new Error("Request cancelled");
    await this.#connect();
    if (signal?.aborted) {
      this.close();
      throw new Error("Request cancelled");
    }
    if (this.#pending)
      throw new Error(
        "Browser busy; only one request per client may be active",
      );
    return new Promise((resolve, reject) => {
      const id = randomUUID();
      const abort = () => {
        this.#fail(
          new Error(
            "Request cancelled or timed out; this client's tabs were revoked",
          ),
        );
        this.#peer?.destroy();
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
        this.#peer?.destroy();
      }
    });
  }
  close() {
    this.#fail(new Error("MCP client shutting down"));
    this.#peer?.destroy();
  }
}
