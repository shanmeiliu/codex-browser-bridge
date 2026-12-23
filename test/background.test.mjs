import test from "node:test";
import assert from "node:assert/strict";
const sleep = () => new Promise((resolve) => setImmediate(resolve));

test("extension requires explicit grant/approval and revokes access on navigation", async () => {
  let popupListener, nativeListener, disconnectListener, updated;
  const responses = [];
  const executions = [];
  const owner = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const other = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  let currentUrl = "https://example.com/page";
  const connection = {
    postMessage: (message) => responses.push(message),
    disconnect() {
      disconnectListener?.();
    },
    onMessage: {
      addListener(fn) {
        nativeListener = (message) => fn({ clientId: owner, ...message });
      },
    },
    onDisconnect: {
      addListener(fn) {
        disconnectListener = fn;
      },
    },
  };
  globalThis.chrome = {
    runtime: {
      id: "extension",
      getURL: (path) => `chrome-extension://extension/${path}`,
      onMessage: {
        addListener(fn) {
          popupListener = fn;
        },
      },
      connectNative: () => connection,
    },
    action: {
      setBadgeText: async () => {},
      setBadgeBackgroundColor: async () => {},
    },
    tabs: {
      query: async () => [{ id: 1, url: currentUrl }],
      onUpdated: {
        addListener(fn) {
          updated = fn;
        },
      },
      onRemoved: { addListener() {} },
    },
    scripting: {
      executeScript: async (request) => {
        if (!request.args)
          return [
            {
              documentId: "doc1",
              result: { url: currentUrl, title: "Shared" },
            },
          ];
        executions.push(request);
        return [
          {
            documentId: "doc1",
            result:
              request.args[0] === "read"
                ? {
                    snapshotId: "snapshot",
                    elements: [
                      {
                        id: "e3",
                        label: "Run cell",
                        sessionToken: "run-token",
                        notebookMethods: ["click"],
                      },
                      {
                        id: "e4",
                        label: "Editor content",
                        fillable: true,
                        editor: "monaco",
                        sessionToken: "editor-token",
                        notebookMethods: ["fill"],
                      },
                      { id: "e1", label: "Run", fillable: false },
                      {
                        id: "e2",
                        label: "Query",
                        fillable: true,
                        sessionToken: "query-token",
                        sessionMethods: ["fill"],
                      },
                    ],
                  }
                : request.world === "MAIN"
                  ? { verified: true, storedSource: request.args[1] }
                  : request.args[0] === "prepareEditor"
                    ? { token: "editor-handoff" }
                    : request.args[0] === "finishEditor"
                      ? { valid: true }
                      : { completed: true },
          },
        ];
      },
    },
  };
  const sender = {
    id: "extension",
    url: "chrome-extension://extension/popup.html",
  };
  await import("../extension/background.js");
  const ui = (message) =>
    new Promise((resolve) => popupListener(message, sender, resolve));
  try {
    assert.equal(
      popupListener(
        { type: "SHARE_ACTIVE" },
        { id: "extension", url: "https://evil.test" },
        () => {},
      ),
      false,
    );
    await ui({ type: "CONNECT" });
    nativeListener({ event: "clients", version: 2, clientIds: [owner] });
    assert.equal((await ui({ type: "STATE" })).result.activeTabShared, false);
    nativeListener({
      id: "0",
      method: "read",
      params: { grantId: "not-shared" },
    });
    await sleep();
    assert.equal(responses.at(-1).ok, false);
    const state = await ui({ type: "SHARE_ACTIVE" });
    assert.equal(state.result.activeTabShared, true);
    const grantId = state.result.grants[0].id;
    nativeListener({
      id: "wrong-origin",
      method: "startNotebookSession",
      params: { grantId, authorization: "Edit and run the notebook" },
    });
    await sleep();
    assert.equal(responses.at(-1).ok, false);
    nativeListener({ id: "1", method: "read", params: { grantId } });
    await sleep();
    assert.equal(responses.at(-1).ok, true);
    assert.equal(
      (
        await ui({
          type: "START_SESSION",
          grantId,
          snapshotId: "wrong",
          choices: [{ token: "query-token", method: "fill" }],
        })
      ).ok,
      false,
    );
    nativeListener({
      id: "2",
      method: "click",
      params: { grantId, snapshotId: "snapshot", elementId: "e1" },
    });
    await sleep();
    assert.equal(executions.length, 1, "click cannot execute before approval");
    assert.equal((await ui({ type: "STATE" })).result.pending.id, "2");
    await ui({ type: "REJECT", id: "2" });
    assert.equal(executions.length, 1);
    assert.equal(responses.at(-1).ok, false);
    nativeListener({
      id: "3",
      method: "click",
      params: { grantId, snapshotId: "snapshot", elementId: "e1" },
    });
    await sleep();
    await ui({ type: "APPROVE", id: "3" });
    assert.equal(executions.length, 2);
    assert.deepEqual(executions.at(-1).target, {
      tabId: 1,
      documentIds: ["doc1"],
    });
    await ui({ type: "REVIEW_SESSION", grantId });
    const session = await ui({
      type: "START_SESSION",
      grantId,
      snapshotId: "snapshot",
      choices: [{ token: "query-token", method: "fill" }],
    });
    assert.equal(session.result.session.remaining, 50);
    const before = executions.length;
    nativeListener({
      id: "session-fill",
      method: "fill",
      params: {
        grantId,
        snapshotId: "snapshot",
        elementId: "e2",
        text: "routine",
      },
    });
    await sleep();
    assert.equal(executions.length, before + 1);
    assert.equal(responses.at(-1).ok, true);
    assert.equal(executions.at(-1).args[1].sessionToken, "query-token");
    assert.equal((await ui({ type: "STATE" })).result.session.remaining, 49);
    nativeListener({
      id: "stale-session",
      method: "fill",
      params: {
        grantId,
        snapshotId: "snapshot",
        elementId: "e2",
        text: "again",
      },
    });
    await sleep();
    assert.equal(
      responses.at(-1).ok,
      false,
      "session never bypasses fresh snapshots",
    );
    await ui({ type: "STOP_SESSION" });
    assert.equal((await ui({ type: "STATE" })).result.session, null);
    nativeListener({ id: "4", method: "read", params: { grantId } });
    await sleep();
    nativeListener({
      id: "5",
      method: "click",
      params: { grantId, snapshotId: "snapshot", elementId: "e1" },
    });
    await sleep();
    updated(1, { status: "loading" });
    assert.equal(responses.at(-1).ok, false);
    assert.equal((await ui({ type: "STATE" })).result.grants.length, 0);
    currentUrl = "https://colab.research.google.com/drive/fixture";
    const notebook = (await ui({ type: "SHARE_ACTIVE" })).result.activeGrantId;
    const request = async (id, method, extra = {}) => {
      nativeListener({ id, method, params: { grantId: notebook, ...extra } });
      await sleep();
      return responses.find((r) => r.id === id);
    };
    assert.equal(
      (await request("no-consent", "startNotebookSession")).ok,
      false,
    );
    assert.equal(
      (
        await request("chat-start", "startNotebookSession", {
          authorization: "Edit and run this notebook for the CUDA test",
        })
      ).ok,
      true,
    );
    for (const [id, method, elementId] of [
      ["auto-code", "fill", "e4"],
      ["auto-run", "click", "e3"],
    ]) {
      await request(id + "-read", "read");
      assert.equal(
        (
          await request(id, method, {
            snapshotId: "snapshot",
            elementId,
            text: "print(1)",
          })
        ).ok,
        true,
      );
      assert.equal((await ui({ type: "STATE" })).result.pending, null);
    }
    assert.equal((await ui({ type: "STATE" })).result.session.remaining, 48);
    assert.equal(
      (
        await request("stale-auto", "click", {
          snapshotId: "snapshot",
          elementId: "e3",
        })
      ).ok,
      false,
    );
    await request("chat-stop", "stopNotebookSession");
    await request("stopped-read", "read");
    await request("stopped-run", "click", {
      snapshotId: "snapshot",
      elementId: "e3",
      notebookSession: true,
      sessionToken: "run-token",
    });
    assert.equal(
      (await ui({ type: "STATE" })).result.pending.id,
      "stopped-run",
      "caller parameters cannot enable a session",
    );
    await ui({ type: "REJECT", id: "stopped-run" });
    nativeListener({ event: "clients", version: 2, clientIds: [owner, other] });
    nativeListener({
      id: "other-list",
      clientId: other,
      method: "list",
      params: {},
    });
    await sleep();
    assert.deepEqual(responses.at(-1).result, []);
    for (const method of [
      "read",
      "click",
      "fill",
      "startNotebookSession",
      "stopNotebookSession",
    ]) {
      nativeListener({
        id: "foreign-" + method,
        clientId: other,
        method,
        params: {
          grantId: notebook,
          authorization: "I approve the notebook",
          snapshotId: "snapshot",
          elementId: "e3",
          text: "x",
        },
      });
      await sleep();
      assert.match(responses.at(-1).error, /not shared/);
    }
    assert.equal(
      (await ui({ type: "SHARE_ACTIVE" })).ok,
      false,
      "multiple clients require explicit selection",
    );
    const transferred = await ui({ type: "SHARE_ACTIVE", clientId: other });
    assert.equal(transferred.result.activeOwner, other);
    assert.notEqual(transferred.result.activeGrantId, notebook);
    assert.equal((await request("old-owner", "read")).ok, false);
    nativeListener({ event: "clients", version: 2, clientIds: [other] });
    assert.equal(
      (await ui({ type: "STATE" })).result.grants.length,
      1,
      "unrelated owner disconnect preserves the tab",
    );
    nativeListener({ event: "clients", version: 2, clientIds: [] });
    assert.equal((await ui({ type: "STATE" })).result.grants.length, 0);
  } finally {
    await ui({ type: "DISCONNECT" });
    delete globalThis.chrome;
  }
});
