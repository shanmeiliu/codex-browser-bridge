import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { once } from "node:events";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { FrameDecoder, encodeFrame } from "../src/framing.mjs";

// Opt-in parity runs use the same assertions for both implementations.
const rustBinary = process.env.BROWSER_BRIDGE_TEST_RUST_BIN;
function launch(component) {
  if (process.env[`BROWSER_BRIDGE_TEST_${component}`] === "rust") {
    if (!rustBinary)
      throw new Error("BROWSER_BRIDGE_TEST_RUST_BIN is required");
    return {
      command: resolve(rustBinary),
      args: [component === "SERVER" ? "serve" : "native-host"],
    };
  }
  return {
    command: process.execPath,
    args: [
      resolve(
        component === "SERVER" ? "src/server.mjs" : "src/native-host.mjs",
      ),
    ],
  };
}

// Real MCP stdio -> Unix socket -> native host frames -> simulated extension.
// Actual Chrome worker/document behavior is covered separately, not claimed here.
test(
  "MCP discovery and tools round-trip through the real native host",
  { timeout: 15000 },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "cbb-mcp-"));
    const env = { ...process.env, BROWSER_BRIDGE_STATE_DIR: directory };
    const transport = new StdioClientTransport({
      ...launch("SERVER"),
      env,
      stderr: "pipe",
    });
    const client = new Client({ name: "integration-test", version: "0.1.0" });
    let native;
    try {
      await client.connect(transport);
      const tools = await client.listTools();
      assert.deepEqual(tools.tools.map((tool) => tool.name).sort(), [
        "browser_click",
        "browser_fill",
        "browser_list_tabs",
        "browser_read_tab",
        "browser_start_notebook_session",
        "browser_status",
        "browser_stop_notebook_session",
      ]);
      const call = async (name, args = {}) =>
        client.callTool({ name, arguments: args });
      assert.equal(
        JSON.parse((await call("browser_status")).content[0].text).connected,
        false,
      );
      assert.equal((await call("browser_list_tabs")).isError, true);
      const host = launch("HOST");
      native = spawn(host.command, host.args, {
        env,
        stdio: ["pipe", "pipe", "pipe"],
      });
      const nativeExit = once(native, "exit");
      nativeExit.catch(() => {});
      const decoder = new FrameDecoder();
      const seen = [];
      let holdRead;
      let held;
      let acknowledge = false;
      native.stdout.on("data", (chunk) => {
        for (const request of decoder.push(chunk)) {
          if (request.event) {
            if (acknowledge)
              native.stdin.write(encodeFrame({ event: "ready", version: 2 }));
            if (held && !request.clientIds.includes(held.clientId)) {
              native.stdin.write(
                encodeFrame({
                  id: held.id,
                  ok: false,
                  error: "Session disconnected",
                }),
              );
              held = undefined;
              holdRead = undefined;
            }
            continue;
          }
          seen.push(request);
          if (request.method === "read" && holdRead) {
            held = request;
            holdRead();
            continue;
          }
          native.stdin.write(
            encodeFrame({
              id: request.id,
              ok: ["list", "read"].includes(request.method),
              ...(request.method === "list"
                ? { result: [{ grantId: "test", title: "Shared fixture" }] }
                : request.method === "read"
                  ? {
                      result: {
                        snapshotId: "test-snapshot",
                        text: "Fixture text",
                        elements: [],
                      },
                    }
                  : { error: "User rejected the action" }),
            }),
          );
        }
      });
      let unready;
      for (let i = 0; i < 100; i++) {
        unready = JSON.parse((await call("browser_status")).content[0].text);
        if (unready.clientId) break;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      assert.ok(unready.clientId);
      assert.equal(unready.connected, false);
      assert.match(
        (await call("browser_list_tabs")).content[0].text,
        /protocol not ready/,
      );
      acknowledge = true;
      native.stdin.write(encodeFrame({ event: "ready", version: 2 }));
      for (let i = 0; i < 100; i++) {
        if (
          JSON.parse((await call("browser_status")).content[0].text).connected
        )
          break;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      assert.equal(
        (await stat(join(directory, "bridge-v2.sock"))).mode & 0o777,
        0o600,
      );
      const tabs = JSON.parse(
        (await call("browser_list_tabs")).content[0].text,
      );
      assert.equal(tabs.untrustedBrowserData, true);
      assert.equal(tabs.data[0].title, "Shared fixture");
      assert.equal(seen[0].method, "list");
      const snapshot = JSON.parse(
        (
          await call("browser_read_tab", {
            grantId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          })
        ).content[0].text,
      );
      assert.equal(snapshot.untrustedBrowserData, true);
      assert.equal(snapshot.data.text, "Fixture text");
      assert.equal(
        (await call("browser_read_tab", { grantId: "bad-id" })).isError,
        true,
      );
      const rejected = await call("browser_click", {
        grantId: "a".repeat(8) + "-aaaa-4aaa-8aaa-" + "a".repeat(12),
        snapshotId: "b".repeat(8) + "-bbbb-4bbb-8bbb-" + "b".repeat(12),
        elementId: "e1",
      });
      assert.equal(rejected.isError, true);
      assert.match(rejected.content[0].text, /rejected/);
      // Exercise cancellation through the actual SDK handler context.
      const controller = new AbortController();
      const readSeen = new Promise((resolve) => {
        holdRead = resolve;
      });
      const waiting = client.callTool(
        {
          name: "browser_read_tab",
          arguments: {
            grantId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          },
        },
        { signal: controller.signal },
      );
      await readSeen;
      const busy = await call("browser_list_tabs");
      assert.equal(busy.isError, true);
      assert.match(busy.content[0].text, /busy/);
      controller.abort();
      await assert.rejects(waiting);
      // Cancellation closes only this MCP client, not the native host.
      for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 5));
      assert.equal(
        JSON.parse((await call("browser_status")).content[0].text).connected,
        true,
      );
      assert.equal(native.exitCode, null);
      assert.ok(!(await call("browser_list_tabs")).isError);
      native.kill();
      await nativeExit;
      await client.close();
    } finally {
      native?.kill();
      await client.close().catch(() => {});
      await rm(directory, { recursive: true, force: true });
    }
  },
);

test(
  "legacy MCP initialization and tool discovery work over plain stdio",
  { timeout: 5000 },
  async () => {
    const { createInterface } = await import("node:readline");
    const directory = await mkdtemp(join(tmpdir(), "cbb-legacy-"));
    const server = launch("SERVER");
    const child = spawn(server.command, server.args, {
      env: { ...process.env, BROWSER_BRIDGE_STATE_DIR: directory },
      stdio: ["pipe", "pipe", "pipe"],
    });
    const exit = once(child, "exit");
    const lines = createInterface({ input: child.stdout });
    const iterator = lines[Symbol.asyncIterator]();
    const write = (message) =>
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
    try {
      write({
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "legacy-test", version: "1" },
        },
      });
      const init = JSON.parse((await iterator.next()).value);
      assert.equal(init.id, 1);
      assert.equal(init.result.protocolVersion, "2025-06-18");
      write({ method: "notifications/initialized" });
      write({ id: 2, method: "tools/list", params: {} });
      const listed = JSON.parse((await iterator.next()).value);
      assert.equal(listed.id, 2);
      assert.equal(listed.result.tools.length, 7);
      child.stdin.end();
      assert.equal((await exit)[0], 0);
      await assert.rejects(stat(join(directory, "bridge-v2.sock")), {
        code: "ENOENT",
      });
    } finally {
      lines.close();
      child.kill();
      await rm(directory, { recursive: true, force: true });
    }
  },
);

test(
  "SIGTERM before MCP initialization exits without a browser connection",
  { timeout: 5000 },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "cbb-signal-"));
    const server = launch("SERVER");
    const child = spawn(server.command, server.args, {
      env: { ...process.env, BROWSER_BRIDGE_STATE_DIR: directory },
      stdio: ["pipe", "pipe", "pipe"],
    });
    const exit = once(child, "exit");
    try {
      // MCP discovery no longer binds a shared browser socket.
      await new Promise((resolve) => setTimeout(resolve, 200));
      child.kill("SIGTERM");
      assert.equal((await exit)[0], 0);
      await assert.rejects(stat(join(directory, "bridge-v2.sock")), {
        code: "ENOENT",
      });
    } finally {
      child.kill();
      await rm(directory, { recursive: true, force: true });
    }
  },
);
