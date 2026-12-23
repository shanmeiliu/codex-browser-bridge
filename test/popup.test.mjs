import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { JSDOM } from "jsdom";

test("Stop is delivered during a state poll and stale responses cannot restore its UI", async () => {
  const dom = new JSDOM(
    await readFile(new URL("../extension/popup.html", import.meta.url), "utf8"),
  );
  const originalInterval = globalThis.setInterval;
  const requests = [];
  globalThis.document = dom.window.document;
  globalThis.setInterval = () => 0;
  globalThis.chrome = {
    runtime: {
      sendMessage: (message) =>
        new Promise((resolve) => requests.push({ message, resolve })),
    },
  };
  try {
    await import("../extension/popup.js");
    assert.equal(requests[0].message.type, "STATE");
    document.getElementById("stop-session").click();
    assert.equal(requests[1].message.type, "STOP_SESSION");
    const state = {
      connected: true,
      activeTabShared: false,
      grants: [],
      pending: null,
      session: null,
      review: null,
    };
    requests[1].resolve({ ok: true, result: state });
    await new Promise((resolve) => setImmediate(resolve));
    requests[0].resolve({
      ok: true,
      result: {
        ...state,
        session: { expiresAt: Date.now() + 60_000, remaining: 50, controls: 1 },
      },
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(
      document.getElementById("session-status").textContent,
      "Ask every time",
    );
  } finally {
    globalThis.setInterval = originalInterval;
    delete globalThis.document;
    delete globalThis.chrome;
    dom.window.close();
  }
});

async function reviewFixture(suffix, check) {
  const dom = new JSDOM(
    await readFile(new URL("../extension/popup.html", import.meta.url), "utf8"),
  );
  const originalInterval = globalThis.setInterval;
  const requests = [];
  let poll;
  let scrolls = 0;
  dom.window.HTMLElement.prototype.scrollIntoView = () => scrolls++;
  globalThis.document = dom.window.document;
  globalThis.setInterval = (callback) => {
    poll = callback;
    return 0;
  };
  globalThis.chrome = {
    runtime: {
      sendMessage: (message) =>
        new Promise((resolve) => requests.push({ message, resolve })),
    },
  };
  const state = {
    connected: true,
    activeTabShared: true,
    activeGrantId: "grant",
    grants: [{ title: "Fixture", url: "https://example.com" }],
    pending: null,
    session: null,
    review: null,
  };
  const tick = () => new Promise((resolve) => setImmediate(resolve));
  try {
    await import(`../extension/popup.js?${suffix}`);
    requests[0].resolve({ ok: true, result: state });
    await tick();
    await check({
      dom,
      requests,
      state,
      tick,
      poll: () => poll(),
      scrolls: () => scrolls,
    });
  } finally {
    globalThis.setInterval = originalInterval;
    delete globalThis.document;
    delete globalThis.chrome;
    dom.window.close();
  }
}

test("session picker requires a choice with multiple clients and sends explicit ownership", async () => {
  await reviewFixture(
    "client-selection",
    async ({ requests, state, tick, poll }) => {
      const a = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        b = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
      poll();
      requests[1].resolve({
        ok: true,
        result: {
          ...state,
          activeTabShared: false,
          activeGrantId: undefined,
          clientIds: [a, b],
          activeOwner: undefined,
        },
      });
      await tick();
      const picker = document.getElementById("client");
      assert.equal(picker.value, "");
      picker.value = b;
      picker.dispatchEvent(new document.defaultView.Event("change"));
      document.getElementById("share").click();
      assert.equal(requests[2].message.clientId, b);
      requests[2].resolve({
        ok: true,
        result: { ...state, clientIds: [a, b], activeOwner: b },
      });
      await tick();
      assert.match(
        document.getElementById("client-status").textContent,
        /bbbbbbbb/,
      );
      document.getElementById("disconnect-client").click();
      assert.equal(requests[3].message.type, "DISCONNECT_CLIENT");
      assert.equal(requests[3].message.clientId, b);
      requests[3].resolve({
        ok: true,
        result: { ...state, clientIds: [a], activeOwner: undefined },
      });
      await tick();
      assert.equal(picker.value, a);
    },
  );
});

test("picker lists all connections across tab owners and updates without losing selection", async () => {
  await reviewFixture(
    "all-connections",
    async ({ requests, state, tick, poll }) => {
      const a = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
      const b = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
      const grants = [
        { clientId: a, title: "LinkedIn", url: "https://example.com/a" },
        { clientId: b, title: "Colab", url: "https://example.com/b" },
      ];
      const picker = document.getElementById("client");
      const update = async (extra) => {
        poll();
        requests
          .at(-1)
          .resolve({ ok: true, result: { ...state, grants, ...extra } });
        await tick();
      };
      await update({ clientIds: [a], activeOwner: a });
      assert.match(
        document.getElementById("client-count").textContent,
        /1 MCP connection detected/,
      );
      await update({ clientIds: [a, b], activeOwner: a });
      assert.deepEqual(
        [...picker.options].map((option) => option.value),
        [a, b],
      );
      assert.equal(picker.value, a);
      assert.match(picker.options[0].title, /LinkedIn/);
      assert.match(picker.options[1].title, /Colab/);
      assert.match(picker.options[1].textContent, /1 shared tab/);
      await update({ clientIds: [a, b], activeOwner: b });
      assert.equal(
        picker.options.length,
        2,
        "active tab ownership never filters connections",
      );
      assert.equal(
        picker.value,
        a,
        "polls preserve the user's transfer selection",
      );
      const before = picker.options[0];
      await update({ clientIds: [a, b], activeOwner: b });
      assert.equal(
        picker.options[0],
        before,
        "unchanged polls leave the dropdown intact",
      );
      await update({ clientIds: [b], activeOwner: b });
      assert.equal(picker.options.length, 1);
      assert.equal(picker.value, b);
    },
  );
});

test("one connection with two tabs is not presented as two isolated chats", async () => {
  await reviewFixture(
    "shared-connection",
    async ({ requests, state, tick, poll }) => {
      const id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
      poll();
      requests[1].resolve({
        ok: true,
        result: {
          ...state,
          clientIds: [id],
          activeOwner: id,
          grants: [
            { clientId: id, title: "LinkedIn", url: "https://example.com/a" },
            { clientId: id, title: "Colab", url: "https://example.com/b" },
          ],
        },
      });
      await tick();
      const picker = document.getElementById("client");
      assert.equal(picker.options.length, 1);
      assert.match(picker.options[0].textContent, /2 shared tabs/);
      assert.match(
        document.getElementById("client-help").title,
        /same clientId share/,
      );
      assert.match(
        document.getElementById("client-count").textContent,
        /^1 MCP connection detected\.$/,
      );
      assert.match(
        document.getElementById("client-help").textContent,
        /Don’t see your chat\? Ask it to call browser_status\./,
      );
    },
  );
});

test("Review reports loading and an empty result beside the button", async () => {
  await reviewFixture(
    "empty-review",
    async ({ requests, state, tick, scrolls }) => {
      const button = document.getElementById("review-session");
      button.click();
      assert.equal(requests[1].message.type, "REVIEW_SESSION");
      assert.equal(button.disabled, true);
      assert.match(button.textContent, /Reading/);
      assert.equal(document.getElementById("session-feedback").hidden, false);
      requests[1].resolve({
        ok: true,
        result: { ...state, review: { snapshotId: "s", controls: [] } },
      });
      await tick();
      assert.equal(button.disabled, false);
      assert.match(
        document.getElementById("session-feedback").textContent,
        /No eligible controls/,
      );
      assert.equal(document.getElementById("session-review").hidden, false);
      assert.equal(document.getElementById("start-session").hidden, true);
      assert.equal(scrolls(), 1);
    },
  );
});

test("Review renders selectable controls and visibly invalidates stale results", async () => {
  await reviewFixture(
    "eligible-review",
    async ({ requests, state, tick, poll }) => {
      document.getElementById("review-session").click();
      requests[1].resolve({
        ok: true,
        result: {
          ...state,
          review: {
            snapshotId: "s",
            controls: [{ label: "View", token: "t", methods: ["click"] }],
          },
        },
      });
      await tick();
      assert.match(
        document.getElementById("session-feedback").textContent,
        /1 eligible/,
      );
      document.querySelector("#session-controls input").click();
      assert.equal(document.getElementById("start-session").disabled, false);
      poll();
      requests[2].resolve({
        ok: true,
        result: { ...state, review: { snapshotId: "new", controls: [] } },
      });
      await tick();
      assert.equal(document.getElementById("session-review").hidden, false);
      assert.match(
        document.getElementById("session-feedback").textContent,
        /snapshot changed/,
      );
      assert.equal(document.getElementById("start-session").disabled, true);
      assert.equal(document.querySelector("#session-controls input"), null);
    },
  );
});

test("Review exposes background failures and missing-worker-data errors inline", async () => {
  await reviewFixture("error-review", async ({ requests, state, tick }) => {
    const button = document.getElementById("review-session");
    button.click();
    requests[1].resolve({ ok: false, error: "Shared document is unavailable" });
    await tick();
    assert.match(
      document.getElementById("session-feedback").textContent,
      /document is unavailable/,
    );
    assert.equal(button.disabled, false);
    button.click();
    requests[2].resolve({ ok: true, result: state });
    await tick();
    assert.match(
      document.getElementById("session-feedback").textContent,
      /Reload the extension/,
    );
    assert.equal(button.disabled, false);
  });
});
