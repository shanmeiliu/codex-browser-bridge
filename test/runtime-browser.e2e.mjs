// Real Chromium DOM + actual MCP server/socket/native host. Only Chrome's native
// port is adapted through Playwright, avoiding any user-profile registration.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import http from "node:http";
import { mkdtemp, cp, readFile, writeFile, rm } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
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
  manifest.host_permissions = [
    "http://127.0.0.1/*",
    "https://colab.research.google.com/*",
  ];
  await writeFile(join(extension, "manifest.json"), JSON.stringify(manifest));
  const crossServer = http.createServer((_request, response) => {
    response.setHeader("Content-Type", "text/html");
    response.end("<button>NEVER_READ_CROSS_ORIGIN</button>");
  });
  crossServer.listen(0, "127.0.0.1");
  await once(crossServer, "listening");
  const components = (
    await readFile("test/fixtures/components.html", "utf8")
  ).replace("__CROSS_PORT__", crossServer.address().port);
  const fixture = (await readFile("test/fixtures/page.html", "utf8")).replace(
    "</html>",
    components + "</html>",
  );
  const frameFixture = await readFile("test/fixtures/frame.html", "utf8");
  const editorFixture = await readFile("test/fixtures/editor.html", "utf8");
  const monacoRoot = resolve("node_modules/monaco-editor/min");
  const httpServer = http.createServer(async (request, response) => {
    const pathname = new URL(request.url, "http://localhost").pathname;
    if (pathname.startsWith("/monaco/")) {
      const path = resolve(monacoRoot, "." + pathname.slice("/monaco".length));
      if (!path.startsWith(monacoRoot + sep)) {
        response.writeHead(403).end();
        return;
      }
      try {
        response.setHeader(
          "Content-Type",
          path.endsWith(".css") ? "text/css" : "text/javascript",
        );
        response.end(await readFile(path));
      } catch {
        response.writeHead(404).end();
      }
      return;
    }
    response.setHeader("Content-Type", "text/html");
    response.end(
      pathname === "/editor"
        ? editorFixture
        : request.url.startsWith("/frame")
          ? frameFixture
          : fixture,
    );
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
  const extraClients = [];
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
    // Adapt both unsolicited lifecycle messages and request replies. The v2
    // ownership handshake must reach the native host before any DOM operation.
    async function relay(request) {
      await worker.evaluate(
        (message) => globalThis.bridgeRequest?.(message),
        request,
      );
    }
    const responsePump = (async () => {
      while (!stopping) {
        const replies = await worker.evaluate(() =>
          globalThis.bridgeReplies.splice(0),
        );
        for (const message of replies) native.stdin.write(encodeFrame(message));
        await sleep();
      }
    })().catch((error) => {
      if (!stopping) relayError = error;
    });
    relays.add(responsePump);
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
    for (let i = 0; i < 100; i++) {
      const status = JSON.parse((await call("browser_status")).content[0].text);
      if (status.connected) break;
      await sleep();
    }
    for (
      let i = 0;
      i < 100 && !(await ui({ type: "STATE" })).result.clientIds.length;
      i++
    )
      await sleep();
    await page.bringToFront();
    const shared = await ui({ type: "SHARE_ACTIVE" });
    assert.equal(shared.ok, true, shared.error);
    let grantId = shared.result.grants[0].id;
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
    snapshot = await read();
    assert.ok(snapshot.text.includes("Visible shadow paragraph"));
    assert.ok(snapshot.text.includes("Visible frame paragraph"));
    assert.ok(!JSON.stringify(snapshot).includes("NEVER_READ"));
    assert.ok(!JSON.stringify(snapshot).includes("private=query"));
    assert.equal(
      snapshot.diagnostics.frames.filter(
        (frame) => frame.status === "accessible",
      ).length,
      1,
    );
    assert.equal(
      snapshot.diagnostics.frames.filter(
        (frame) => frame.status === "inaccessible",
      ).length,
      1,
    );
    assert.ok(snapshot.diagnostics.openShadowRoots >= 4);
    assert.ok(
      snapshot.elements.some(
        (e) => e.label === "GPU settings" && e.role === "menuitem",
      ),
    );
    let target = snapshot.elements.find((e) => e.label === "GPU settings");
    result = call("browser_click", {
      grantId,
      snapshotId: snapshot.snapshotId,
      elementId: target.id,
    });
    approval = await pending();
    assert.equal(
      await page.locator("#shadow-result").innerText(),
      "No shadow action",
    );
    await ui({ type: "APPROVE", id: approval.id });
    const menuOutcome = unwrap(await result);
    assert.equal(menuOutcome.completed, false);
    assert.equal(menuOutcome.requiresInspection, true);
    assert.deepEqual(menuOutcome.dispatchedEvents, ["mousedown", "mouseup"]);
    assert.equal(
      await page.locator("#shadow-result").innerText(),
      "Menu mouseup complete",
    );
    // Reset only the disposable fixture for the existing stale-host checks.
    await page.locator("#shadow-result").evaluate((node) => {
      node.textContent = "No shadow action";
    });
    snapshot = await read();
    target = snapshot.elements.find((e) => e.label === "Shadow query");
    assert.ok(target?.fillable);
    result = call("browser_fill", {
      grantId,
      snapshotId: snapshot.snapshotId,
      elementId: target.id,
      text: "Shadow value",
    });
    approval = await pending();
    assert.equal(
      await page.locator("#shadow-panel input").first().inputValue(),
      "",
    );
    await ui({ type: "APPROVE", id: approval.id });
    unwrap(await result);
    assert.equal(
      await page.locator("#shadow-panel input").first().inputValue(),
      "Shadow value",
    );
    snapshot = await read();
    target = snapshot.elements.find((e) => e.label === "Slotted action");
    assert.ok(target);
    result = call("browser_click", {
      grantId,
      snapshotId: snapshot.snapshotId,
      elementId: target.id,
    });
    approval = await pending();
    // Hiding a containing host after the snapshot must prevent execution.
    await page.locator("#shadow-panel").evaluate((node) => {
      node.style.opacity = "0";
    });
    await ui({ type: "APPROVE", id: approval.id });
    assert.equal((await result).isError, true);
    assert.equal(
      await page.locator("#shadow-result").innerText(),
      "No shadow action",
    );
    await page.locator("#shadow-panel").evaluate((node) => {
      node.style.opacity = "";
    });
    snapshot = await read();
    target = snapshot.elements.find((e) => e.label === "Slotted action");
    result = call("browser_click", {
      grantId,
      snapshotId: snapshot.snapshotId,
      elementId: target.id,
    });
    approval = await pending();
    await ui({ type: "APPROVE", id: approval.id });
    unwrap(await result);
    assert.equal(
      await page.locator("#shadow-result").innerText(),
      "Shadow action complete",
    );
    snapshot = await read();
    target = snapshot.elements.find((e) => e.label === "Frame query");
    assert.ok(target?.fillable && target.frameId && target.frameUrl);
    result = call("browser_fill", {
      grantId,
      snapshotId: snapshot.snapshotId,
      elementId: target.id,
      text: "Frame value",
    });
    approval = await pending();
    assert.equal(
      approval.url,
      `http://127.0.0.1:${httpServer.address().port}/frame`,
    );
    assert.equal(
      await page.frameLocator("#child").locator("input").first().inputValue(),
      "",
    );
    await ui({ type: "APPROVE", id: approval.id });
    unwrap(await result);
    assert.equal(
      await page.frameLocator("#child").locator("input").first().inputValue(),
      "Frame value",
    );
    snapshot = await read();
    target = snapshot.elements.find((e) => e.label === "Frame action");
    result = call("browser_click", {
      grantId,
      snapshotId: snapshot.snapshotId,
      elementId: target.id,
    });
    approval = await pending();
    await ui({ type: "APPROVE", id: approval.id });
    unwrap(await result);
    assert.equal(
      await page.frameLocator("#child").locator("#frame-result").innerText(),
      "Frame action complete",
    );
    snapshot = await read();
    target = snapshot.elements.find((e) => e.label === "Frame action");
    result = call("browser_click", {
      grantId,
      snapshotId: snapshot.snapshotId,
      elementId: target.id,
    });
    approval = await pending();
    await page
      .frameLocator("#child")
      .locator("body")
      .evaluate(() => {
        history.pushState({}, "", "/frame?route=changed");
        document.querySelector("#frame-result").textContent = "Route changed";
      });
    await ui({ type: "APPROVE", id: approval.id });
    assert.equal((await result).isError, true);
    assert.equal(
      await page.frameLocator("#child").locator("#frame-result").innerText(),
      "Route changed",
    );
    // Chrome may report a whole-tab update for this subframe route change.
    // Preserve conservative revocation; explicitly reshare in this fixture.
    if (!(await ui({ type: "STATE" })).result.grants.length) {
      await page.bringToFront();
      const reshared = await ui({ type: "SHARE_ACTIVE" });
      assert.equal(reshared.ok, true, reshared.error);
      grantId = reshared.result.grants[0].id;
    }
    snapshot = await read();
    target = snapshot.elements.find((e) => e.label === "Frame action");
    result = call("browser_click", {
      grantId,
      snapshotId: snapshot.snapshotId,
      elementId: target.id,
    });
    approval = await pending();
    await page.evaluate(
      () =>
        new Promise((resolve) => {
          const frame = document.querySelector("#child");
          frame.addEventListener("load", resolve, { once: true });
          frame.src = "/frame?replaced=true";
        }),
    );
    await ui({ type: "APPROVE", id: approval.id });
    assert.equal((await result).isError, true);
    assert.equal(
      await page.frameLocator("#child").locator("#frame-result").innerText(),
      "No frame action",
    );
    await page.reload();
    assert.equal((await call("browser_read_tab", { grantId })).isError, true);
    assert.equal((await ui({ type: "STATE" })).result.grants.length, 0);
    await page.goto(`http://127.0.0.1:${httpServer.address().port}/editor`);
    await page.waitForFunction(() => window.editorReady);
    await page.bringToFront();
    const editorGrant = await ui({ type: "SHARE_ACTIVE" });
    assert.equal(editorGrant.ok, true, editorGrant.error);
    grantId = editorGrant.result.grants[0].id;
    for (const text of [
      "globalThis.editorCodeRan = true;\n// café 🌍\n",
      "replacement",
      "",
    ]) {
      snapshot = await read();
      target = snapshot.elements.find((e) => e.label === "First editor source");
      assert.equal(target?.editor, "monaco", JSON.stringify(snapshot.elements));
      assert.equal(target.fillable, true);
      const before = await page.evaluate(() => firstEditor.getValue());
      result = call("browser_fill", {
        grantId,
        snapshotId: snapshot.snapshotId,
        elementId: target.id,
        text,
      });
      approval = await pending();
      assert.equal(approval.editor, "monaco");
      assert.equal(approval.text, text);
      assert.equal(await page.evaluate(() => firstEditor.getValue()), before);
      await ui({ type: "APPROVE", id: approval.id });
      const outcome = unwrap(await result);
      assert.equal(outcome.verified, true, outcome.reason);
      assert.equal(outcome.completed, true);
      assert.equal(await page.evaluate(() => firstEditor.getValue()), text);
      assert.equal(
        await page.evaluate(() => secondEditor.getValue()),
        "OTHER_EDITOR_UNCHANGED",
      );
      assert.equal(
        await page.evaluate(() => typeof globalThis.editorCodeRan),
        "undefined",
      );
      assert.equal(await page.locator("[data-cbb-editor-target]").count(), 0);
    }
    // Registry unavailable: fail explicitly without falling back to textarea fill.
    await page.evaluate(() => {
      window.savedMonaco = window.monaco;
      window.monaco = undefined;
    });
    snapshot = await read();
    target = snapshot.elements.find((e) => e.label === "First editor source");
    result = call("browser_fill", {
      grantId,
      snapshotId: snapshot.snapshotId,
      elementId: target.id,
      text: "must not appear",
    });
    approval = await pending();
    await ui({ type: "APPROVE", id: approval.id });
    const unsupported = unwrap(await result);
    assert.equal(unsupported.verified, false);
    assert.match(unsupported.reason, /unavailable/);
    assert.equal(await page.evaluate(() => firstEditor.getValue()), "");
    assert.equal(await page.locator("[data-cbb-editor-target]").count(), 0);
    await page.evaluate(() => {
      window.monaco = window.savedMonaco;
      firstEditor.updateOptions({ readOnly: true });
    });
    snapshot = await read();
    target = snapshot.elements.find((e) => e.label === "First editor source");
    // Monaco can expose a non-readonly textarea while its editor model is readonly.
    if (target?.fillable) {
      result = call("browser_fill", {
        grantId,
        snapshotId: snapshot.snapshotId,
        elementId: target.id,
        text: "blocked",
      });
      approval = await pending();
      await ui({ type: "APPROVE", id: approval.id });
      assert.equal(unwrap(await result).verified, false);
    }
    assert.equal(await page.evaluate(() => firstEditor.getValue()), "");
    await page.evaluate(() => {
      firstEditor.updateOptions({ readOnly: false });
      window.swapListener = firstEditor.onDidChangeModelContent(() => {
        swapListener.dispose();
        firstEditor.setModel(
          monaco.editor.createModel("replacement model", "plaintext"),
        );
      });
    });
    snapshot = await read();
    target = snapshot.elements.find((e) => e.label === "First editor source");
    result = call("browser_fill", {
      grantId,
      snapshotId: snapshot.snapshotId,
      elementId: target.id,
      text: "approved source",
    });
    approval = await pending();
    await ui({ type: "APPROVE", id: approval.id });
    assert.equal(unwrap(await result).verified, false);
    assert.equal(
      await page.evaluate(() => firstEditor.getValue()),
      "replacement model",
    );
    assert.equal(await page.locator("[data-cbb-editor-target]").count(), 0);
    assert.ifError(relayError);
    // Simulated Colab origin served entirely from our local fixture. No Google
    // service or signed-in browser profile is used. Monaco remains real.
    await context.route(
      "https://colab.research.google.com/**",
      async (route) => {
        const path = new URL(route.request().url()).pathname;
        const local = await fetch(
          `http://127.0.0.1:${httpServer.address().port}${path.startsWith("/monaco/") ? path : "/editor"}`,
        );
        await route.fulfill({
          status: local.status,
          contentType: local.headers.get("content-type"),
          body: Buffer.from(await local.arrayBuffer()),
        });
      },
    );
    await page.goto(
      "https://colab.research.google.com/drive/disposable-fixture",
    );
    await page.waitForFunction(() => window.editorReady);
    await page.evaluate(() => {
      const run = document.createElement("button");
      run.setAttribute("aria-label", "Run cell");
      run.textContent = "Run cell";
      run.onclick = () => (document.body.dataset.ran = firstEditor.getValue());
      document.body.prepend(run);
    });
    await page.bringToFront();
    grantId = (await ui({ type: "SHARE_ACTIVE" })).result.activeGrantId;
    const session = unwrap(
      await call("browser_start_notebook_session", {
        grantId,
        authorization: "Please edit and run cells for this notebook test",
      }),
    );
    assert.equal(session.kind, "notebook");
    snapshot = await read();
    target = snapshot.elements.find((e) => e.label === "First editor source");
    const autoFill = unwrap(
      await call("browser_fill", {
        grantId,
        snapshotId: snapshot.snapshotId,
        elementId: target.id,
        text: "verified notebook source",
      }),
    );
    assert.equal(autoFill.verified, true);
    assert.equal((await ui({ type: "STATE" })).result.pending, null);
    snapshot = await read();
    target = snapshot.elements.find((e) => e.label === "Run cell");
    assert.equal(
      unwrap(
        await call("browser_click", {
          grantId,
          snapshotId: snapshot.snapshotId,
          elementId: target.id,
        }),
      ).completed,
      true,
    );
    assert.equal(
      await page.locator("body").getAttribute("data-ran"),
      "verified notebook source",
    );
    assert.equal((await ui({ type: "STATE" })).result.session.remaining, 48);
    assert.equal(
      (
        await call("browser_click", {
          grantId,
          snapshotId: snapshot.snapshotId,
          elementId: target.id,
        })
      ).isError,
      true,
    );
    await call("browser_stop_notebook_session", { grantId });
    snapshot = await read();
    target = snapshot.elements.find((e) => e.label === "Run cell");
    result = call("browser_click", {
      grantId,
      snapshotId: snapshot.snapshotId,
      elementId: target.id,
    });
    approval = await pending();
    await ui({ type: "REJECT", id: approval.id });
    assert.equal((await result).isError, true);
    await call("browser_start_notebook_session", {
      grantId,
      authorization: "Continue editing and running the test notebook",
    });
    await page.evaluate(() => (window.monaco = undefined));
    snapshot = await read();
    target = snapshot.elements.find((e) => e.label === "First editor source");
    assert.equal(
      unwrap(
        await call("browser_fill", {
          grantId,
          snapshotId: snapshot.snapshotId,
          elementId: target.id,
          text: "unverified",
        }),
      ).verified,
      false,
    );
    assert.equal((await ui({ type: "STATE" })).result.session, null);
    await page.reload();
    assert.equal((await call("browser_read_tab", { grantId })).isError, true);
    console.log(
      `${runtime}: chat-authorized notebook fill/run, Stop, stale snapshot, failed verification and navigation revocation passed on a simulated Colab origin.`,
    );
    // Two independent MCP processes share one browser/native host. No caller
    // can read or transfer the other caller's grant; popup selection owns handoff.
    const aStatus = JSON.parse((await call("browser_status")).content[0].text);
    const secondClient = new Client({ name: "second-session", version: "1" });
    extraClients.push(secondClient);
    await secondClient.connect(
      new StdioClientTransport({
        command: runtime === "node" ? binary : process.execPath,
        args: runtime === "node" ? ["serve"] : [resolve("src/server.mjs")],
        env,
        stderr: "pipe",
      }),
    );
    const callB = (name, args = {}) =>
      secondClient.callTool({ name, arguments: args });
    const bStatus = JSON.parse((await callB("browser_status")).content[0].text);
    assert.notEqual(aStatus.clientId, bStatus.clientId);
    const assertPicker = async (ids) => {
      // Exercise the popup's own STATE polling/rendering, not just worker state.
      await popup.waitForFunction((ids) => {
        const actual = [...document.querySelectorAll("#client option")].map(
          (option) => option.value,
        );
        return (
          actual.length === ids.length && ids.every((id) => actual.includes(id))
        );
      }, ids);
      assert.match(
        await popup.locator("#client-count").innerText(),
        new RegExp(`^${ids.length} MCP connection`),
      );
    };
    await assertPicker([aStatus.clientId, bStatus.clientId]);
    assert.deepEqual(unwrap(await callB("browser_list_tabs")), []);
    // Reload revoked the earlier grant. Assign it explicitly to B.
    await page.waitForFunction(() => window.editorReady);
    await page.bringToFront();
    const shareB = await ui({
      type: "SHARE_ACTIVE",
      clientId: bStatus.clientId,
    });
    assert.equal(shareB.ok, true, shareB.error);
    const bGrant = shareB.result.activeGrantId;
    await assertPicker([aStatus.clientId, bStatus.clientId]);
    assert.equal(
      (await call("browser_read_tab", { grantId: bGrant })).isError,
      true,
    );
    assert.ok(
      unwrap(await callB("browser_read_tab", { grantId: bGrant })).snapshotId,
    );
    // Reassign via the popup: rotate the grant and revoke old approval state.
    const toA = await ui({ type: "SHARE_ACTIVE", clientId: aStatus.clientId });
    assert.equal(toA.ok, true, toA.error);
    const aGrant = toA.result.activeGrantId;
    await assertPicker([aStatus.clientId, bStatus.clientId]);
    assert.notEqual(aGrant, bGrant);
    assert.equal(
      (await callB("browser_read_tab", { grantId: bGrant })).isError,
      true,
    );
    await call("browser_start_notebook_session", {
      grantId: aGrant,
      authorization: "Edit and execute this test notebook",
    });
    const backB = await ui({
      type: "SHARE_ACTIVE",
      clientId: bStatus.clientId,
    });
    const keptGrant = backB.result.activeGrantId;
    assert.equal(backB.result.session, null);
    assert.equal(
      (
        await call("browser_start_notebook_session", {
          grantId: aGrant,
          authorization: "Edit and execute this test notebook",
        })
      ).isError,
      true,
    );
    // Give A a different tab, leave B's notebook shared, cancel A's pending
    // mutation through the SDK, then close A. B must remain connected throughout.
    const otherPage = await context.newPage();
    await otherPage.goto(`http://127.0.0.1:${httpServer.address().port}/`);
    await otherPage.bringToFront();
    const aOther = (
      await ui({ type: "SHARE_ACTIVE", clientId: aStatus.clientId })
    ).result.activeGrantId;
    const aSnapshot = unwrap(
      await call("browser_read_tab", { grantId: aOther }),
    );
    const aTarget = aSnapshot.elements.find((e) => e.fillable);
    const cancel = new AbortController();
    const abandoned = client.callTool(
      {
        name: "browser_fill",
        arguments: {
          grantId: aOther,
          snapshotId: aSnapshot.snapshotId,
          elementId: aTarget.id,
          text: "must not execute",
        },
      },
      { signal: cancel.signal },
    );
    await pending();
    assert.match(
      (await callB("browser_read_tab", { grantId: keptGrant })).content[0].text,
      /busy/,
    );
    cancel.abort();
    await assert.rejects(abandoned);
    for (
      let i = 0;
      i < 100 &&
      (await ui({ type: "STATE" })).result.grants.some((g) => g.id === aOther);
      i++
    )
      await sleep();
    assert.equal((await ui({ type: "STATE" })).result.pending, null);
    assert.equal(
      (await ui({ type: "STATE" })).result.grants.some((g) => g.id === aOther),
      false,
    );
    await assertPicker([bStatus.clientId]);
    let resumed;
    for (let i = 0; i < 100; i++) {
      resumed = await callB("browser_read_tab", { grantId: keptGrant });
      if (!resumed.isError) break;
      assert.match(resumed.content[0].text, /busy/);
      await sleep();
    }
    assert.ok(unwrap(resumed).snapshotId);
    await client.close();
    assert.equal(native.exitCode, null);
    assert.ok(
      unwrap(await callB("browser_read_tab", { grantId: keptGrant }))
        .snapshotId,
    );
    console.log(
      `${runtime}: two real MCP sessions passed ownership isolation, handoff, global busy, cancellation isolation and first-client shutdown survival.`,
    );
    console.log(
      `${runtime}: DOM, shadow/frame guards and approval/revocation passed. Real Monaco source replacement, Unicode/empty input, model readback, second-editor isolation and unsupported/read-only/swapped-model rejection passed. Chrome native port adapted by Playwright.`,
    );
  } finally {
    stopping = true;
    await Promise.allSettled([...relays]);
    await client.close().catch(() => {});
    await Promise.allSettled(extraClients.map((c) => c.close()));
    native?.kill();
    await nativeExit?.catch(() => {});
    await context?.close();
    await new Promise((resolve) => httpServer.close(resolve));
    await new Promise((resolve) => crossServer.close(resolve));
    await rm(root, { recursive: true, force: true });
  }
}
