import test from "node:test";
import assert from "node:assert/strict";
const sleep = () => new Promise((resolve) => setImmediate(resolve));

test("extension requires explicit grant/approval and revokes access on navigation", async () => {
  let popupListener, nativeListener, disconnectListener, updated;
  const responses = [];
  const executions = [];
  const connection = {
    postMessage: (message) => responses.push(message),
    disconnect() {
      disconnectListener?.();
    },
    onMessage: {
      addListener(fn) {
        nativeListener = fn;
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
      query: async () => [{ id: 1, url: "https://example.com/page" }],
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
              result: { url: "https://example.com/page", title: "Shared" },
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
                    elements: [{ id: "e1", label: "Run", fillable: false }],
                  }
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
    nativeListener({ id: "1", method: "read", params: { grantId } });
    await sleep();
    assert.equal(responses.at(-1).ok, true);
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
  } finally {
    await ui({ type: "DISCONNECT" });
    delete globalThis.chrome;
  }
});
