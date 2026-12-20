import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { pageOperation } from "../extension/page.js";
function fixture() {
  const dom = new JSDOM(
    '<title>Fixture</title><body><p>Hello world</p><label>Query<input id="query" aria-label="Query"></label><input id="password" type="password" value="PRIVATE"><input type="hidden" value="PRIVATE"><input type="file"><button id="go">Run</button><a href="javascript:alert(1)">Unsafe link</a></body>',
    {
      url: "https://example.com/path?secret=yes#private",
      runScripts: "outside-only",
    },
  );
  // jsdom has no layout/innerText implementation; layout is exercised separately
  // in real Chrome during unpacked-extension acceptance testing.
  dom.window.HTMLElement.prototype.getClientRects = () => [
    { width: 10, height: 10 },
  ];
  Object.defineProperty(dom.window.HTMLElement.prototype, "innerText", {
    get() {
      return this.textContent;
    },
  });
  dom.window.TextEncoder = TextEncoder;
  const run = (operation, params) =>
    dom.window.eval(
      `(${pageOperation.toString()})(${JSON.stringify(operation)},${JSON.stringify(params || {})})`,
    );
  return { dom, run };
}
test("snapshot excludes password/hidden/file controls and returns only safe metadata", () => {
  const { dom, run } = fixture();
  const snapshot = run("read");
  assert.equal(snapshot.url, "https://example.com/path");
  assert.equal(snapshot.elements.length, 2);
  assert.ok(!JSON.stringify(snapshot).includes("PRIVATE"));
  assert.deepEqual(
    Array.from(snapshot.elements, (e) => e.label),
    ["Query", "Run"],
  );
  dom.window.close();
});
test("fill dispatches input events and invalidates the snapshot", () => {
  const { dom, run } = fixture();
  const snapshot = run("read");
  const field = dom.window.document.querySelector("#query");
  let events = 0;
  field.addEventListener("input", () => events++);
  run("fill", {
    snapshotId: snapshot.snapshotId,
    elementId: "e1",
    text: "hello",
  });
  assert.equal(field.value, "hello");
  assert.equal(events, 1);
  assert.throws(
    () => run("click", { snapshotId: snapshot.snapshotId, elementId: "e2" }),
    /Stale/,
  );
  dom.window.close();
});
test("detached, relabelled and newly sensitive controls cannot be acted on", () => {
  for (const mutate of [
    (node) => node.remove(),
    (node) => node.setAttribute("aria-label", "Changed"),
    (node) => {
      node.type = "password";
    },
    (node) => {
      node.style.opacity = "0";
    },
  ]) {
    const { dom, run } = fixture();
    const snapshot = run("read");
    mutate(dom.window.document.querySelector("#query"));
    assert.throws(
      () =>
        run("fill", {
          snapshotId: snapshot.snapshotId,
          elementId: "e1",
          text: "hello",
        }),
      /changed/i,
    );
    dom.window.close();
  }
});

test("large Unicode pages and long link metadata stay within native message budget", () => {
  const { dom, run } = fixture();
  const doc = dom.window.document;
  doc.querySelector("p").textContent = "天".repeat(50_000);
  for (let i = 0; i < 100; i++) {
    const link = doc.createElement("a");
    link.href = "https://example.com/" + "x".repeat(3000);
    link.textContent = "Long destination";
    doc.body.append(link);
  }
  const snapshot = run("read");
  assert.equal(snapshot.truncated, true);
  assert.ok(Buffer.byteLength(JSON.stringify(snapshot)) <= 200_000);
  dom.window.close();
});
