import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { pageOperation } from "../extension/page.js";
function fixture(url = "https://example.com/path?secret=yes#private") {
  const dom = new JSDOM(
    '<title>Fixture</title><body><p>Hello world</p><label>Query<input id="query" aria-label="Query"></label><input id="password" type="password" value="PRIVATE"><input type="hidden" value="PRIVATE"><input type="file"><button id="go">Run</button><a href="javascript:alert(1)">Unsafe link</a></body>',
    {
      url,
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
test("notebook sessions allow only main-document Monaco and exact Run cell controls", () => {
  const { dom, run } = fixture("https://colab.research.google.com/drive/test");
  const body = dom.window.document.body;
  body.insertAdjacentHTML(
    "beforeend",
    '<button id="cell" aria-label="Run cell"></button><button>Run all</button><button>Save</button><div class="monaco-editor"><textarea class="inputarea" aria-label="Source"></textarea></div><form><button aria-label="Run cell"></button></form>',
  );
  let snapshot = run("read");
  const cell = snapshot.elements.find((e) => e.label === "Run cell");
  assert.deepEqual(Array.from(cell.notebookMethods), ["click"]);
  assert.deepEqual(
    Array.from(
      snapshot.elements.find((e) => e.label === "Source").notebookMethods,
    ),
    ["fill"],
  );
  assert.equal(
    snapshot.elements.find((e) => e.label === "Save").notebookMethods,
    undefined,
  );
  assert.equal(
    snapshot.elements.filter((e) => e.notebookMethods?.includes("click"))
      .length,
    1,
  );
  body.querySelector("#cell").setAttribute("aria-label", "Delete cell");
  assert.throws(
    () =>
      run("click", {
        snapshotId: snapshot.snapshotId,
        elementId: cell.id,
        sessionToken: cell.sessionToken,
        notebookSession: true,
        notebookUrl: "https://colab.research.google.com/drive/test",
      }),
    /changed/,
  );
  snapshot = run("read");
  const source = snapshot.elements.find((e) => e.label === "Source");
  const prepared = run("prepareEditor", {
    snapshotId: snapshot.snapshotId,
    elementId: source.id,
    sessionToken: source.sessionToken,
    notebookSession: true,
    notebookUrl: "https://colab.research.google.com/drive/test",
    text: "print(1)",
  });
  assert.equal(run("finishEditor", prepared).valid, true);
  dom.window.close();
});
test("session identities bind a specific unchanged node and exclude risky controls", () => {
  const { dom, run } = fixture();
  const body = dom.window.document.body;
  body.insertAdjacentHTML(
    "beforeend",
    '<button id="view">View</button><button type="button">Execute</button><a href="/next">Next</a><form><input aria-label="Form query"><button>Form button</button></form><textarea aria-label="Draft"></textarea>',
  );
  let snapshot = run("read");
  const field = snapshot.elements.find((e) => e.label === "Query");
  assert.deepEqual(Array.from(field.sessionMethods), ["fill"]);
  for (const label of [
    "Run",
    "Execute",
    "Next",
    "Form query",
    "Form button",
    "Draft",
  ])
    assert.equal(
      snapshot.elements.find((e) => e.label === label).sessionToken,
      undefined,
    );
  const button = snapshot.elements.find((e) => e.label === "View");
  assert.equal(
    run("read").elements.find((e) => e.label === "View").sessionToken,
    button.sessionToken,
  );
  const node = dom.window.document.getElementById("view");
  node.replaceWith(node.cloneNode(true));
  snapshot = run("read");
  const replacement = snapshot.elements.find((e) => e.label === "View");
  assert.notEqual(replacement.sessionToken, button.sessionToken);
  assert.throws(
    () =>
      run("click", {
        snapshotId: snapshot.snapshotId,
        elementId: replacement.id,
        sessionToken: button.sessionToken,
      }),
    /Session control/,
  );
  // Becoming a form control after inspection also prevents automatic dispatch.
  snapshot = run("read");
  const current = snapshot.elements.find((e) => e.label === "Query");
  const form = dom.window.document.createElement("form");
  body.append(form);
  form.append(dom.window.document.getElementById("query"));
  assert.throws(
    () =>
      run("fill", {
        snapshotId: snapshot.snapshotId,
        elementId: current.id,
        sessionToken: current.sessionToken,
        text: "blocked",
      }),
    /Session control/,
  );
  dom.window.close();
});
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

test("Monaco targets require verified input and cleanup consumes the transaction", () => {
  const { dom, run } = fixture();
  const container = dom.window.document.createElement("div");
  container.className = "monaco-editor";
  container.innerHTML =
    '<textarea class="inputarea" aria-label="Code source"></textarea>';
  dom.window.document.body.append(container);
  let snapshot = run("read");
  let target = snapshot.elements.find((e) => e.label === "Code source");
  assert.equal(target.editor, "monaco");
  assert.throws(
    () =>
      run("fill", {
        snapshotId: snapshot.snapshotId,
        elementId: target.id,
        text: "print(1)",
      }),
    /verified editor input/,
  );
  snapshot = run("read");
  target = snapshot.elements.find((e) => e.label === "Code source");
  const prepared = run("prepareEditor", {
    snapshotId: snapshot.snapshotId,
    elementId: target.id,
    text: "print(1)",
  });
  assert.equal(
    container.querySelector("textarea").getAttribute("data-cbb-editor-target"),
    prepared.token,
  );
  assert.throws(() => run("finishEditor", { token: "wrong" }), /unavailable/);
  assert.equal(run("finishEditor", prepared).valid, true);
  assert.equal(
    container.querySelector("textarea").hasAttribute("data-cbb-editor-target"),
    false,
  );
  assert.throws(() => run("finishEditor", prepared), /unavailable/);
  dom.window.close();
});

test("click sends one bounded mouse sequence for custom menu controls", () => {
  const { dom, run } = fixture();
  const menu = dom.window.document.createElement("div");
  menu.setAttribute("role", "menuitem");
  menu.textContent = "Runtime settings";
  dom.window.document.body.append(menu);
  const events = [];
  for (const type of ["mousedown", "mouseup", "click"]) {
    menu.addEventListener(type, (event) => {
      events.push([event.type, event.isTrusted, event.bubbles, event.composed]);
    });
  }
  const snapshot = run("read");
  const target = snapshot.elements.find((e) => e.label === "Runtime settings");
  run("click", { snapshotId: snapshot.snapshotId, elementId: target.id });
  assert.deepEqual(events, [
    ["mousedown", false, true, true],
    ["mouseup", false, true, true],
    ["click", false, true, true],
  ]);
  dom.window.close();
});

test("a target changed by mousedown is not clicked or replayed", () => {
  const { dom, run } = fixture();
  const button = dom.window.document.querySelector("#go");
  let clicks = 0;
  button.addEventListener("mousedown", () => button.remove());
  button.addEventListener("click", () => clicks++);
  const snapshot = run("read");
  const params = { snapshotId: snapshot.snapshotId, elementId: "e2" };
  const outcome = run("click", params);
  assert.equal(outcome.completed, false);
  assert.equal(outcome.requiresInspection, true);
  assert.deepEqual(Array.from(outcome.dispatchedEvents), ["mousedown"]);
  assert.equal(clicks, 0);
  assert.throws(() => run("click", params), /Stale/);
  dom.window.close();
});

test("component-heavy pages exceed the former root limit but stay bounded", () => {
  const { dom, run } = fixture();
  const doc = dom.window.document;
  for (let i = 0; i < 513; i++) {
    const host = doc.createElement("test-control");
    doc.body.append(host);
    host.attachShadow({ mode: "open" }).innerHTML =
      i === 150 ? "<button>Runtime dialog</button>" : "<span>Component</span>";
  }
  const snapshot = run("read");
  assert.ok(snapshot.elements.some((e) => e.label === "Runtime dialog"));
  assert.equal(snapshot.diagnostics.openShadowRoots, 512);
  assert.ok(snapshot.diagnostics.limitsReached.includes("boundaries"));
  assert.ok(snapshot.truncated);
  assert.ok(Buffer.byteLength(JSON.stringify(snapshot)) <= 200_000);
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

test("nested open roots, slots and menu roles produce usable snapshot targets", () => {
  const { dom, run } = fixture();
  const host = dom.window.document.createElement("test-panel");
  dom.window.document.body.append(host);
  const root = host.attachShadow({ mode: "open" });
  root.innerHTML =
    '<style>NEVER_READ_STYLE</style><p>Shadow paragraph</p><input aria-label="Shadow query"><slot-button>Slotted action</slot-button><div role="menuitem">GPU settings</div><input type="password" value="NEVER_READ_PASSWORD">';
  root.querySelector("slot-button").attachShadow({ mode: "open" }).innerHTML =
    "<button><slot></slot></button>";
  const snapshot = run("read");
  assert.ok(snapshot.text.includes("Shadow paragraph"));
  assert.ok(!JSON.stringify(snapshot).includes("NEVER_READ"));
  assert.ok(snapshot.elements.some((e) => e.label === "Slotted action"));
  assert.ok(
    snapshot.elements.some(
      (e) => e.label === "GPU settings" && e.role === "menuitem",
    ),
  );
  const field = snapshot.elements.find((e) => e.label === "Shadow query");
  run("fill", {
    snapshotId: snapshot.snapshotId,
    elementId: field.id,
    text: "shadow value",
  });
  assert.equal(root.querySelector("input").value, "shadow value");
  assert.equal(snapshot.diagnostics.openShadowRoots, 2);
  dom.window.close();
});

test("hidden, inert or replaced shadow hosts invalidate captured targets", () => {
  for (const mutate of [
    (host) => {
      host.style.opacity = "0";
    },
    (host) => host.setAttribute("inert", ""),
    (host) => host.replaceWith(host.cloneNode()),
  ]) {
    const { dom, run } = fixture();
    const host = dom.window.document.createElement("test-panel");
    dom.window.document.body.append(host);
    host.attachShadow({ mode: "open" }).innerHTML =
      "<button>Shadow action</button>";
    const snapshot = run("read");
    const button = snapshot.elements.find((e) => e.label === "Shadow action");
    mutate(host);
    assert.throws(
      () =>
        run("click", { snapshotId: snapshot.snapshotId, elementId: button.id }),
      /changed/i,
    );
    assert.ok(!run("read").elements.some((e) => e.label === "Shadow action"));
    dom.window.close();
  }
});

test("closed roots are not traversed and snapshot scan limits are reported", () => {
  const { dom, run } = fixture();
  const doc = dom.window.document;
  const closed = doc.createElement("closed-panel");
  doc.body.append(closed);
  closed.attachShadow({ mode: "closed" }).innerHTML =
    "<button>NEVER_READ_CLOSED</button>";
  for (let i = 0; i < 105; i++) {
    const button = doc.createElement("button");
    button.textContent = `Extra ${i}`;
    doc.body.append(button);
  }
  let parent = doc.body;
  for (let i = 0; i < 270; i++) {
    const child = doc.createElement("div");
    parent.append(child);
    parent = child;
  }
  parent.textContent = "NEVER_READ_TOO_DEEP";
  const snapshot = run("read");
  assert.equal(snapshot.elements.length, 100);
  assert.ok(snapshot.truncated);
  assert.ok(snapshot.diagnostics.limitsReached.includes("controls"));
  assert.ok(snapshot.diagnostics.limitsReached.includes("depth"));
  assert.ok(!JSON.stringify(snapshot).includes("NEVER_READ"));
  assert.ok(snapshot.diagnostics.visitedNodes <= 20_000);
  dom.window.close();
});
