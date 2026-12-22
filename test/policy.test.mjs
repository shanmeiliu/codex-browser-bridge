import test from "node:test";
import assert from "node:assert/strict";
import {
  requireGrant,
  publicUrl,
  validateAction,
  startSession,
  sessionAllows,
  SESSION_MS,
  startNotebookSession,
} from "../extension/policy.js";

test("chat-authorized notebook scope is bounded and refuses other pages", () => {
  const grant = {
    url: "https://colab.research.google.com/drive/notebook-id",
    expiresAt: 1000,
  };
  const authorization = "Please edit and run this notebook for my CUDA test";
  grant.session = startNotebookSession(grant, authorization, 10);
  assert.equal(grant.session.expiresAt, 1000);
  assert.equal(
    sessionAllows(grant, { notebookMethods: ["click"] }, "click", 11),
    true,
  );
  assert.equal(
    sessionAllows(grant, { sessionMethods: ["click"] }, "click", 11),
    false,
  );
  assert.equal(
    sessionAllows(grant, { notebookMethods: ["click"] }, "fill", 11),
    false,
  );
  assert.equal(
    sessionAllows(grant, { notebookMethods: ["click"] }, "click", 1000),
    false,
  );
  grant.session.remaining = 0;
  assert.equal(
    sessionAllows(grant, { notebookMethods: ["click"] }, "click", 11),
    false,
  );
  for (const url of [
    "https://evil.test/drive/notebook-id",
    "http://colab.research.google.com/drive/id",
    "https://colab.research.google.com/",
    "https://colab.research.google.com/drive/a/b",
  ])
    assert.throws(() =>
      startNotebookSession({ ...grant, url }, authorization, 10),
    );
  for (const value of [undefined, "yes", " ".repeat(30), "a".repeat(1001)])
    assert.throws(() => startNotebookSession(grant, value, 10));
});

test("sessions authorize only reviewed control/method pairs within time and quota", () => {
  const element = { sessionToken: "token", sessionMethods: ["fill"] };
  const grant = {
    expiresAt: 10 + SESSION_MS * 2,
    snapshot: { elements: [element] },
  };
  grant.session = startSession(grant, [{ token: "token", method: "fill" }], 10);
  assert.equal(grant.session.expiresAt, 10 + SESSION_MS);
  assert.equal(sessionAllows(grant, element, "fill", 11), true);
  assert.equal(sessionAllows(grant, element, "click", 11), false);
  assert.equal(
    sessionAllows(grant, { ...element, sessionToken: "new" }, "fill", 11),
    false,
  );
  assert.equal(sessionAllows(grant, element, "fill", 10 + SESSION_MS), false);
  assert.equal(
    sessionAllows({ expiresAt: grant.expiresAt }, element, "fill", 11),
    false,
  );
  grant.session.remaining = 0;
  assert.equal(sessionAllows(grant, element, "fill", 11), false);
  grant.expiresAt = 15;
  assert.equal(
    startSession(grant, [{ token: "token", method: "fill" }], 10).expiresAt,
    15,
  );
  for (const choices of [
    [],
    [{ token: "token", method: "click" }],
    [{ token: "unknown", method: "fill" }],
    Array(21).fill({ token: "token", method: "fill" }),
  ])
    assert.throws(() => startSession(grant, choices, 10));
});

test("only shared unexpired grants and HTTP(S) pages are accepted", () => {
  assert.equal(
    publicUrl("https://example.com/path?credential=private#secret"),
    "https://example.com/path",
  );
  for (const url of [
    "chrome://settings",
    "file:///private.txt",
    "https://name:pass@example.com/",
  ])
    assert.throws(() => publicUrl(url));
  const grants = new Map([["one", { expiresAt: 100 }]]);
  assert.equal(requireGrant(grants, "one", 99).expiresAt, 100);
  assert.throws(() => requireGrant(grants, "one", 100));
  assert.throws(() => requireGrant(grants, "unshared", 0));
});
test("actions must reference the current snapshot and an eligible control", () => {
  const grant = {
    snapshot: {
      snapshotId: "fresh",
      elements: [
        { id: "e1", fillable: true },
        { id: "e2", fillable: false },
      ],
    },
  };
  const params = { snapshotId: "fresh", elementId: "e1", text: "hello" };
  assert.equal(validateAction(grant, params, "fill").id, "e1");
  assert.throws(() =>
    validateAction(grant, { ...params, snapshotId: "old" }, "fill"),
  );
  assert.throws(() =>
    validateAction(grant, { ...params, elementId: "e2" }, "fill"),
  );
  assert.throws(() =>
    validateAction(grant, { ...params, text: "x".repeat(10001) }, "fill"),
  );
  assert.throws(() => validateAction(grant, params, "evaluate"));
});
