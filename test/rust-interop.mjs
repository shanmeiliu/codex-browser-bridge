// Opt-in: requires a prebuilt Rust executable. Chrome is simulated; no user
// profile, registration, settings or real browser tabs are touched.
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const binary = resolve(
  process.argv[2] || "rust/target/debug/codex-browser-bridge-rs",
);
for (const [server, host] of [
  ["node", "node"],
  ["node", "rust"],
  ["rust", "node"],
  ["rust", "rust"],
]) {
  console.log(`\nInterop: ${server} MCP server + ${host} native host`);
  const result = spawnSync(process.execPath, ["--test", "test/mcp.test.mjs"], {
    stdio: "inherit",
    env: {
      ...process.env,
      BROWSER_BRIDGE_TEST_SERVER: server,
      BROWSER_BRIDGE_TEST_HOST: host,
      BROWSER_BRIDGE_TEST_RUST_BIN: binary,
    },
    timeout: 30_000,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status || 1);
}
