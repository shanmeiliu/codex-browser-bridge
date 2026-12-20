// Real Chromium DOM + actual MCP server/socket/native host. Only Chrome's native
// port is adapted through Playwright, avoiding any user-profile registration.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import http from "node:http";
import { mkdtemp, cp, readFile, writeFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { FrameDecoder, encodeFrame } from "../src/framing.mjs";

const binary = resolve(
  process.argv[2] || "rust/target/release/codex-browser-bridge-rs",
);
const sleep = () => new Promise((resolve) => setTimeout(resolve, 10));
for (const runtime of ["node", "rust"]) {
  const root = await mkdtemp("/tmp/cbb-dom-");
  const extension = join(root, "extension");
  await cp(resolve("extension"), extension, { recursive: true });
  const manifest = JSON.parse(
    await readFile(join(extension, "manifest.json"), "utf8"),
  );
  // Headless tests cannot grant toolbar activeTab. Fixture-only access is added
  // solely to this disposable extension copy, never the real manifest.
  manifest.host_permissions = ["http://127.0.0.1/*"];
  await writeFile(join(extension, "manifest.json"), JSON.stringify(manifest));
  const fixture = await readFile("test/fixtures/page.html", "utf8");
  const httpServer = http.createServer((_request, response) => {
    response.setHeader("Content-Type", "text/html");
    response.end(fixture);
  });
  httpServer.listen(0, "127.0.0.1");
  await once(httpServer, "listening");
  const env = { ...process.env, BROWSER_BRIDGE_STATE_DIR: join(root, "state") };
  const command = runtime === "rust" ? binary : process.execPath;
  const serverArgs =
    runtime === "rust" ? ["serve"] : [resolve("src/server.mjs")];
  const hostArgs =
    runtime === "rust" ? ["native-host"] : [resolve("src/native-host.mjs")];
  const client = new Client({ name: "real-dom-interop", version: "0.1.0" });
  let context, native, nativeExit, relayError;
  let stopping = false;
  const relays = new Set();
  try {
    context = await chromium.launchPersistentContext(join(root, "profile"), {
      channel: "chromium",
      headless: true,
      args: [
        `--disable-extensions-except=${extension}`,
        `--load-extension=${extension}`,
      ],
    });
    const worker =
      context.serviceWorkers()[0] ||
      (await context.waitForEvent("serviceworker"));
    const extensionId = new URL(worker.url()).host;
    await worker.evaluate(() => {
      globalThis.bridgeReplies = [];
      chrome.runtime.connectNative = () => ({
        onMessage: {
          addListener(fn) {
            globalThis.bridgeRequest = fn;
          },
        },
        onDisconnect: {
          addListener(fn) {
            globalThis.bridgeDisconnect = fn;
          },
        },
        postMessage(message) {
          globalThis.bridgeReplies.push(message);
        },
        disconnect() {
          globalThis.bridgeDisconnect?.();
        },
      });
    });
    await client.connect(
      new StdioClientTransport({
        command,
        args: serverArgs,
        env,
        stderr: "pipe",
      }),
    );
    native = spawn(command, hostArgs, { env, stdio: ["pipe", "pipe", "pipe"] });
    nativeExit = once(native, "exit");
    const decoder = new FrameDecoder();
    async function relay(request) {
      await worker.evaluate(
        (message) => globalThis.bridgeRequest(message),
        request,
      );
      for (let i = 0; i < 6_000 && !stopping; i++) {
        const reply = await worker.evaluate((id) => {
          const index = globalThis.bridgeReplies.findIndex(
            (reply) => reply.id === id,
          );
          return index < 0
            ? null
            : globalThis.bridgeReplies.splice(index, 1)[0];
        }, request.id);
        if (reply) {
          native.stdin.write(encodeFrame(reply));
          return;
        }
        await sleep();
      }
      if (!stopping) throw new Error("Native port adapter timed out");
    }
    native.stdout.on("data", (chunk) => {
      for (const request of decoder.push(chunk)) {
        const promise = relay(request)
          .catch((error) => {
            if (!stopping) relayError = error;
          })
          .finally(() => relays.delete(promise));
        relays.add(promise);
      }
    });
    const page = await context.newPage();
    await page.goto(`http://127.0.0.1:${httpServer.address().port}/`);
    const popup = await context.newPage();
    await popup.goto(`chrome-extension://${extensionId}/popup.html`);
    const ui = (message) =>
      popup.evaluate((message) => chrome.runtime.sendMessage(message), message);
    const call = (name, args = {}) =>
      client.callTool({ name, arguments: args });
    const unwrap = (result) => {
      if (relayError) throw relayError;
      assert.ok(!result.isError, JSON.stringify(result));
      return JSON.parse(result.content[0].text).data;
    };
    await ui({ type: "CONNECT" });
    await page.bringToFront();
    const shared = await ui({ type: "SHARE_ACTIVE" });
    assert.equal(shared.ok, true, shared.error);
    const grantId = shared.result.grants[0].id;
    assert.equal(unwrap(await call("browser_list_tabs"))[0].grantId, grantId);
    const read = async () =>
      unwrap(await call("browser_read_tab", { grantId }));
    const pending = async () => {
      for (let i = 0; i < 200; i++) {
        const value = (await ui({ type: "STATE" })).result.pending;
        if (value) return value;
        await sleep();
      }
      throw relayError || new Error("Missing approval prompt");
    };
    let snapshot = await read();
    const field = snapshot.elements.find((element) => element.fillable);
    assert.ok(field);
    let result = call("browser_fill", {
      grantId,
      snapshotId: snapshot.snapshotId,
      elementId: field.id,
      text: "Rejected text",
    });
    let approval = await pending();
    assert.equal(await page.locator("input").first().inputValue(), "");
    await ui({ type: "REJECT", id: approval.id });
    assert.equal((await result).isError, true);
    snapshot = await read();
    result = call("browser_fill", {
      grantId,
      snapshotId: snapshot.snapshotId,
      elementId: field.id,
      text: "Hello from the bridge",
    });
    approval = await pending();
    assert.equal(await page.locator("input").first().inputValue(), "");
    await ui({ type: "APPROVE", id: approval.id });
    unwrap(await result);
    assert.equal(
      await page.locator("input").first().inputValue(),
      "Hello from the bridge",
    );
    snapshot = await read();
    const button = snapshot.elements.find(
      (element) => element.tag === "button",
    );
    result = call("browser_click", {
      grantId,
      snapshotId: snapshot.snapshotId,
      elementId: button.id,
    });
    approval = await pending();
    await ui({ type: "APPROVE", id: approval.id });
    unwrap(await result);
    assert.ok(
      (await page.locator("body").innerText()).includes(
        "Hello from the bridge",
      ),
    );
    await page.reload();
    assert.equal((await call("browser_read_tab", { grantId })).isError, true);
    assert.equal((await ui({ type: "STATE" })).result.grants.length, 0);
    assert.ifError(relayError);
    console.log(
      `${runtime}: real DOM read, rejection, approved fill/click and reload revocation passed through actual MCP server and native host. Chrome native port adapted by Playwright.`,
    );
  } finally {
    stopping = true;
    await Promise.allSettled([...relays]);
    await client.close().catch(() => {});
    native?.kill();
    await nativeExit?.catch(() => {});
    await context?.close();
    await new Promise((resolve) => httpServer.close(resolve));
    await rm(root, { recursive: true, force: true });
  }
}
