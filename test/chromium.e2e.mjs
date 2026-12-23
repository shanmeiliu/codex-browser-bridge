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
    '<!doctype html><title>Browser Bridge fixture</title><label>Query <input aria-label="Query" id="query"></label><input type="password" value="secret"><button style="opacity:0">Invisible</button><button id="run">Run</button><div role="button" id="view">View</div><p id="result">Not run</p><script>document.querySelector("#view").onclick=()=>document.body.dataset.view="selected";document.querySelector("#run").onclick=()=>document.querySelector("#result").textContent="Ran: "+document.querySelector("#query").value</script>',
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
          globalThis.testRequest = (message) =>
            fn({
              clientId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
              ...message,
            });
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
  await worker.evaluate(() =>
    globalThis.testRequest({
      event: "clients",
      version: 2,
      clientIds: ["aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"],
    }),
  );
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
  assert.equal(first.result.elements.length, 3);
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
  await page.bringToFront();
  // Exercise the actual popup event handlers, not just background messages.
  // evaluate clicks keep the fixture tab active; this test opens the popup UI
  // in a normal extension page because headless Chrome has no toolbar popup.
  await popup.waitForFunction(
    () => !document.getElementById("review-session").disabled,
  );
  await popup.evaluate(() => document.getElementById("review-session").click());
  await popup.waitForFunction(
    () => !document.getElementById("session-review").hidden,
  );
  assert.match(
    await popup.locator("#session-feedback").innerText(),
    /2 eligible controls/,
  );
  assert.equal(await popup.locator("#session-controls input").count(), 2);
  const review = await ui({ type: "STATE" });
  const candidate = review.result.review.controls.find(
    (e) => e.label === "Query",
  );
  assert.ok(candidate);
  assert.ok(!review.result.review.controls.some((e) => e.label === "Run"));
  await popup.evaluate(() => {
    for (const checkbox of document.querySelectorAll("#session-controls input"))
      checkbox.click();
    document.getElementById("start-session").click();
  });
  await popup.waitForFunction(() =>
    document
      .getElementById("session-status")
      .textContent.includes("Session active"),
  );
  assert.equal((await ui({ type: "STATE" })).result.session.remaining, 50);
  for (const text of ["Continuous one", "Continuous two"]) {
    const snapshot = (await reply(await send("read", { grantId }))).result;
    const target = snapshot.elements.find((e) => e.label === "Query");
    const outcome = await reply(
      await send("fill", {
        grantId,
        snapshotId: snapshot.snapshotId,
        elementId: target.id,
        text,
      }),
    );
    assert.equal(outcome.ok, true);
    assert.equal(await page.locator("#query").inputValue(), text);
    assert.equal((await ui({ type: "STATE" })).result.pending, null);
  }
  const clickSnapshot = (await reply(await send("read", { grantId }))).result;
  const view = clickSnapshot.elements.find((e) => e.label === "View");
  assert.equal(
    (
      await reply(
        await send("click", {
          grantId,
          snapshotId: clickSnapshot.snapshotId,
          elementId: view.id,
        }),
      )
    ).ok,
    true,
  );
  assert.equal(
    await page.locator("body").getAttribute("data-view"),
    "selected",
  );
  assert.equal((await ui({ type: "STATE" })).result.session.remaining, 47);
  // Sensitive code execution remains a separate approval even within a session.
  const executionSnapshot = (await reply(await send("read", { grantId })))
    .result;
  const execution = executionSnapshot.elements.find((e) => e.label === "Run");
  const executionId = await send("click", {
    grantId,
    snapshotId: executionSnapshot.snapshotId,
    elementId: execution.id,
  });
  assert.equal((await ui({ type: "STATE" })).result.pending.id, executionId);
  await ui({ type: "REJECT", id: executionId });
  assert.equal((await reply(executionId)).ok, false);
  await ui({ type: "STOP_SESSION" });
  const stoppedSnapshot = (await reply(await send("read", { grantId }))).result;
  const stoppedId = await send("fill", {
    grantId,
    snapshotId: stoppedSnapshot.snapshotId,
    elementId: stoppedSnapshot.elements.find((e) => e.label === "Query").id,
    text: "must ask",
  });
  assert.equal((await ui({ type: "STATE" })).result.pending.id, stoppedId);
  assert.equal(await page.locator("#query").inputValue(), "Continuous two");
  await ui({ type: "REJECT", id: stoppedId });
  // Start again to verify navigation revokes an active session as well as sharing.
  const nextReview = await ui({ type: "REVIEW_SESSION", grantId });
  await ui({
    type: "START_SESSION",
    grantId,
    snapshotId: nextReview.result.review.snapshotId,
    choices: [{ token: candidate.token, method: "fill" }],
  });
  await page.reload();
  for (
    let i = 0;
    i < 50 && (await ui({ type: "STATE" })).result.grants.length;
    i++
  )
    await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal((await ui({ type: "STATE" })).result.grants.length, 0);
  assert.equal((await ui({ type: "STATE" })).result.session, null);
  await popup.bringToFront();
  await popup.reload();
  await popup.getByText("No tabs shared").waitFor();
  assert.equal(await popup.locator("#share").innerText(), "Share this tab");
  await mkdir("artifacts", { recursive: true });
  await popup.locator("body").screenshot({ path: "artifacts/popup.png" });
  console.log(
    "Real Chromium passed: load extension, document snapshot, approval-gated fill/click, session fill/click, sensitive-action gating, stop/navigation revocation, popup rendering. Native port and toolbar grant were simulated as documented.",
  );
} finally {
  await context?.close();
  await new Promise((resolve) => server.close(resolve));
  await rm(root, { recursive: true, force: true });
}
