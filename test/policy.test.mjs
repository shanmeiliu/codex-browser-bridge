import test from "node:test";
import assert from "node:assert/strict";
import {
  requireGrant,
  publicUrl,
  validateAction,
} from "../extension/policy.js";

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
