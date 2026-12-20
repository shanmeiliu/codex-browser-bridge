import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("setup previews Node and Rust without touching registration; refuses replacement", async () => {
  const home = await mkdtemp(join(tmpdir(), "cbb-setup-"));
  const state = join(home, "state");
  const run = (...args) =>
    spawnSync(
      process.execPath,
      ["scripts/setup.mjs", "--extension-id", "a".repeat(32), ...args],
      {
        encoding: "utf8",
        env: { ...process.env, HOME: home, BROWSER_BRIDGE_STATE_DIR: state },
      },
    );
  try {
    const node = JSON.parse(run().stdout);
    const rust = JSON.parse(run("--runtime", "rust").stdout);
    assert.equal(node.mode, "preview-only");
    assert.equal(rust.mode, "preview-only");
    assert.deepEqual(rust.mcp.args, ["serve"]);
    assert.match(rust.launcher, /'native-host'/);
    assert.match(
      rust.mcp.command,
      /rust\/target\/release\/codex-browser-bridge-rs$/,
    );
    await assert.rejects(stat(state), { code: "ENOENT" });
    assert.notEqual(run("--runtime", "invalid").status, 0);
    assert.equal(run("--install").status, 0);
    const before = await Promise.all(
      node.writes.map((path) => readFile(path, "utf8")),
    );
    assert.equal(
      run("--install").status,
      0,
      "identical registration is idempotent",
    );
    assert.notEqual(run("--runtime", "rust", "--install").status, 0);
    assert.deepEqual(
      await Promise.all(node.writes.map((path) => readFile(path, "utf8"))),
      before,
      "changing runtime cannot silently overwrite a working registration",
    );
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
