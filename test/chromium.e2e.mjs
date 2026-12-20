// Real Chromium extension/DOM smoke test in a disposable profile. The native port
// is simulated; the separate MCP test exercises the actual native host process.
import { chromium } from "playwright";
import assert from "node:assert/strict";
import http from "node:http";
import { once } from "node:events";
import { mkdtemp, cp, readFile, writeFile, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = await mkdtemp(join(tmpdir(), "cbb-chrome-"));
const extension = join(root, "extension");
await cp(resolve("extension"), extension, { recursive: true });
const manifest = JSON.parse(
  await readFile(join(extension, "manifest.json"), "utf8"),
);
// Automated headless tests cannot invoke Chrome's toolbar activeTab grant.
// Add fixture-only access in the TEMPORARY COPY, never the shipped manifest.
manifest.host_permissions = ["http://127.0.0.1/*"];
await writeFile(join(extension, "manifest.json"), JSON.stringify(manifest));
const server = http.createServer((_request, response) => {
  response.setHeader("Content-Type", "text/html");
  response.end(
    '<!doctype html><title>Browser Bridge fixture</title><label>Query <input aria-label="Query" id="query"></label><input type="password" value="secret"><button style="opacity:0">Invisible</button><button id="run">Run</button><p id="result">Not run</p><script>document.querySelector("#run").onclick=()=>document.querySelector("#result").textContent="Ran: "+document.querySelector("#query").value</script>',
  );
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
let context;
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
    globalThis.testReplies = [];
    chrome.runtime.connectNative = () => ({
      onMessage: {
        addListener(fn) {
          globalThis.testRequest = fn;
        },
      },
      onDisconnect: {
        addListener(fn) {
          globalThis.testDisconnect = fn;
        },
      },
      postMessage(reply) {
        globalThis.testReplies.push(reply);
      },
      disconnect() {
        globalThis.testDisconnect?.();
      },
    });
  });
  const page = await context.newPage();
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  const ui = (message) =>
    popup.evaluate((message) => chrome.runtime.sendMessage(message), message);
  const send = async (method, params) => {
    const id = crypto.randomUUID();
    await worker.evaluate((message) => globalThis.testRequest(message), {
      id,
      method,
      params,
    });
    return id;
  };
  const reply = async (id) => {
    for (let i = 0; i < 100; i++) {
      const value = await worker.evaluate(
        (id) => globalThis.testReplies.find((message) => message.id === id),
        id,
      );
      if (value) return value;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error("Timed out waiting for extension reply");
  };
  await ui({ type: "CONNECT" });
  await page.bringToFront();
  const shared = await ui({ type: "SHARE_ACTIVE" });
  assert.equal(shared.ok, true, shared.error);
  await popup.waitForFunction(() =>
    document.querySelector("#share").classList.contains("shared"),
  );
  assert.equal(
    await popup.locator("#share").innerText(),
    "✓ This tab is shared",
  );
  const grantId = shared.result.grants[0].id;
  const first = await reply(await send("read", { grantId }));
  assert.equal(first.ok, true);
  const field = first.result.elements.find((e) => e.label === "Query");
  assert.ok(field?.fillable);
  assert.ok(!first.result.elements.some((e) => e.label === "Invisible"));
  assert.equal(first.result.elements.length, 2);
  assert.ok(!JSON.stringify(first.result).includes("secret"));
  const fillId = await send("fill", {
    grantId,
    snapshotId: first.result.snapshotId,
    elementId: field.id,
    text: "Hello from MCP",
  });
  assert.equal(
    await page.locator("#query").inputValue(),
    "",
    "must wait for user approval",
  );
  const pending = (await ui({ type: "STATE" })).result.pending;
  assert.equal(pending.id, fillId);
  await ui({ type: "APPROVE", id: fillId });
  assert.equal((await reply(fillId)).ok, true);
  assert.equal(await page.locator("#query").inputValue(), "Hello from MCP");
  const second = await reply(await send("read", { grantId }));
  const button = second.result.elements.find((e) => e.label === "Run");
  const clickId = await send("click", {
    grantId,
    snapshotId: second.result.snapshotId,
    elementId: button.id,
  });
  await ui({ type: "APPROVE", id: clickId });
  assert.equal((await reply(clickId)).ok, true);
  assert.equal(
    await page.locator("#result").innerText(),
    "Ran: Hello from MCP",
  );
  await page.reload();
  for (
    let i = 0;
    i < 50 && (await ui({ type: "STATE" })).result.grants.length;
    i++
  )
    await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal((await ui({ type: "STATE" })).result.grants.length, 0);
  await popup.bringToFront();
  await popup.reload();
  await popup.getByText("No tabs shared").waitFor();
  assert.equal(await popup.locator("#share").innerText(), "Share this tab");
  await mkdir("artifacts", { recursive: true });
  await popup.locator("body").screenshot({ path: "artifacts/popup.png" });
  console.log(
    "Real Chromium passed: load extension, document snapshot, approval-gated fill/click, navigation revocation, popup rendering. Native port and toolbar grant were simulated as documented.",
  );
} finally {
  await context?.close();
  await new Promise((resolve) => server.close(resolve));
  await rm(root, { recursive: true, force: true });
}
