// Compare local bridge implementations, NOT browser/website performance.
// Real MCP SDK -> real server -> private socket -> real native host -> fixed
// simulated Chrome replies. No user browser, registration or config is touched.
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile, stat } from "node:fs/promises";
import { tmpdir, cpus, totalmem, release, arch } from "node:os";
import { resolve, join, dirname } from "node:path";
import { performance } from "node:perf_hooks";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { FrameDecoder, encodeFrame } from "../src/framing.mjs";

const args = process.argv.slice(2);
function option(name, fallback) {
  return args.includes(name) ? args[args.indexOf(name) + 1] : fallback;
}
function count(name, fallback) {
  const value = Number(option(name, fallback));
  assert.ok(Number.isInteger(value) && value > 0 && value <= 10_000, name);
  return value;
}
const trials = count("--trials", 7);
const samples = count("--samples", 300);
const warmup = count("--warmup", 30);
const startupTrials = count("--startup-trials", 15);
const binary = resolve(
  option("--binary", "rust/target/release/codex-browser-bridge-rs"),
);
const output = resolve(option("--output", "artifacts/runtime-benchmark.json"));
await stat(binary);
const grantId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const snapshotId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const tabs = [
  {
    grantId,
    title: "Benchmark fixture",
    url: "https://example.invalid/fixture",
    expiresAt: 2_000_000_000_000,
  },
];
function snapshot(length, controls) {
  return {
    snapshotId,
    title: "Benchmark fixture",
    url: "https://example.invalid/fixture",
    text: "A harmless local browser bridge fixture. "
      .repeat(Math.ceil(length / 40))
      .slice(0, length),
    elements: Array.from({ length: controls }, (_, i) => ({
      id: `e${i + 1}`,
      label: `Fixture control ${i + 1}`,
      tag: "button",
      fillable: false,
    })),
    truncated: false,
  };
}
const fixtures = {
  list: tabs,
  read_small: snapshot(1_000, 10),
  read_large: snapshot(50_000, 100),
};
const cases = [
  { name: "status", tool: "browser_status", args: {} },
  { name: "list", tool: "browser_list_tabs", args: {} },
  { name: "read_small", tool: "browser_read_tab", args: { grantId } },
  { name: "read_large", tool: "browser_read_tab", args: { grantId } },
];
function launch(runtime, mode) {
  return runtime === "rust"
    ? { command: binary, args: [mode] }
    : {
        command: process.execPath,
        args: [
          resolve(mode === "serve" ? "src/server.mjs" : "src/native-host.mjs"),
        ],
      };
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function rss(pids) {
  const rows = execFileSync(
    "/bin/ps",
    ["-o", "pid=,rss=", "-p", pids.join(",")],
    { encoding: "utf8" },
  )
    .trim()
    .split("\n")
    .map((line) => line.trim().split(/\s+/).map(Number));
  return Object.fromEntries(rows.map(([pid, kib]) => [pid, kib * 1024]));
}

async function session(runtime) {
  const directory = await mkdtemp(join(tmpdir(), "cbb-bench-"));
  const env = { ...process.env, BROWSER_BRIDGE_STATE_DIR: directory };
  const server = launch(runtime, "serve");
  const transport = new StdioClientTransport({
    ...server,
    env,
    stderr: "pipe",
  });
  const client = new Client({
    name: "identical-benchmark-client",
    version: "0.1.0",
  });
  let host;
  let fixture = fixtures.read_small;
  let hostExit;
  let failure;
  const started = performance.now();
  async function close() {
    await client.close().catch(() => {});
    if (host && host.exitCode === null) host.kill();
    await hostExit?.catch(() => {});
    await rm(directory, { recursive: true, force: true });
  }
  try {
    await client.connect(transport);
    const mcpReadyMs = performance.now() - started;
    assert.equal((await client.listTools()).tools.length, 7);
    const native = launch(runtime, "native-host");
    const hostStarted = performance.now();
    host = spawn(native.command, native.args, {
      env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    hostExit = once(host, "exit");
    const decoder = new FrameDecoder();
    host.stdout.on("data", (chunk) => {
      try {
        for (const request of decoder.push(chunk)) {
          if (request.event) {
            host.stdin.write(encodeFrame({ event: "ready", version: 2 }));
            continue;
          }
          assert.ok(["list", "read"].includes(request.method));
          host.stdin.write(
            encodeFrame({
              id: request.id,
              ok: true,
              result: request.method === "list" ? fixtures.list : fixture,
            }),
          );
        }
      } catch (error) {
        failure = error;
        host.kill();
      }
    });
    const call = async (tool, args) => {
      if (failure) throw failure;
      return client.callTool({ name: tool, arguments: args });
    };
    let connected = false;
    for (let i = 0; i < 500; i++) {
      connected = JSON.parse(
        (await call("browser_status", {})).content[0].text,
      ).connected;
      if (connected) break;
      await sleep(1);
    }
    assert.ok(connected);
    const hostReadyMs = performance.now() - hostStarted;
    const serverPid = transport.pid;
    assert.ok(serverPid);
    function check(result, name) {
      assert.ok(!result.isError, JSON.stringify(result));
      const parsed = JSON.parse(result.content[0].text);
      if (name === "status") assert.equal(parsed.connected, true);
      else {
        assert.equal(parsed.untrustedBrowserData, true);
        assert.deepEqual(parsed.data, fixtures[name]);
      }
    }
    return {
      startup: { mcpReadyMs, hostReadyMs },
      select(name) {
        fixture = fixtures[name];
      },
      call,
      check,
      memory() {
        const measured = rss([serverPid, host.pid]);
        return {
          serverRssBytes: measured[serverPid],
          nativeHostRssBytes: measured[host.pid],
        };
      },
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}

function stats(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const percentile = (p) =>
    sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)];
  return {
    n: values.length,
    median: percentile(0.5),
    p95: percentile(0.95),
    min: sorted[0],
    max: sorted.at(-1),
  };
}
const results = {
  timestamp: new Date().toISOString(),
  machine: {
    cpu: cpus()[0].model,
    logicalCpus: cpus().length,
    totalMemoryBytes: totalmem(),
    kernel: release(),
    arch: arch(),
    node: process.version,
    rust: execFileSync("rustc", ["--version"], { encoding: "utf8" }).trim(),
    os: execFileSync("sw_vers", ["-productVersion"], {
      encoding: "utf8",
    }).trim(),
  },
  settings: {
    trials,
    samples,
    warmup,
    startupTrials,
    binary,
    protocol: "SDK-negotiated",
    architecture:
      "v2: native-host-owned broker, one MCP client; status includes a broker round trip",
    order:
      "alternating runtime order by trial; rotating workload order by trial",
    memory: "Untimed RSS snapshots, not peak RSS or unique physical footprint",
    browser: "simulated fixed Chrome replies; no real DOM execution",
    launcher:
      "Both MCP servers launched directly by the same SDK StdioClientTransport",
    nativePayloadBytes: Object.fromEntries(
      Object.entries(fixtures).map(([name, value]) => [
        name,
        encodeFrame({ id: grantId, ok: true, result: value }).length - 4,
      ]),
    ),
  },
  startup: { node: [], rust: [] },
  rounds: [],
};
for (let trial = 0; trial < startupTrials; trial++) {
  for (const runtime of trial % 2 ? ["rust", "node"] : ["node", "rust"]) {
    const s = await session(runtime);
    try {
      results.startup[runtime].push(s.startup);
    } finally {
      await s.close();
    }
  }
}
console.log(
  `Process startup: ${startupTrials} fresh pairs per implementation complete.`,
);
for (let trial = 0; trial < trials; trial++) {
  for (const runtime of trial % 2 ? ["rust", "node"] : ["node", "rust"]) {
    const s = await session(runtime);
    const round = { trial, runtime, cases: {} };
    try {
      round.memoryBefore = s.memory();
      for (let i = 0; i < cases.length; i++) {
        const c = cases[(trial + i) % cases.length];
        s.select(c.name);
        for (let j = 0; j < warmup; j++)
          s.check(await s.call(c.tool, c.args), c.name);
        const timesMs = [];
        const begin = performance.now();
        for (let j = 0; j < samples; j++) {
          const start = performance.now();
          const result = await s.call(c.tool, c.args);
          timesMs.push(performance.now() - start);
          s.check(result, c.name);
        }
        round.cases[c.name] = {
          timesMs,
          requestsPerSecondIncludingValidation:
            (samples * 1000) / (performance.now() - begin),
        };
      }
      round.memoryAfter = s.memory();
      results.rounds.push(round);
      console.log(`Completed trial ${trial + 1}/${trials}: ${runtime}.`);
    } finally {
      await s.close();
    }
  }
}
results.summary = {};
for (const runtime of ["node", "rust"]) {
  const rounds = results.rounds.filter((r) => r.runtime === runtime);
  results.summary[runtime] = {
    startup: Object.fromEntries(
      ["mcpReadyMs", "hostReadyMs"].map((name) => [
        name,
        stats(results.startup[runtime].map((r) => r[name])),
      ]),
    ),
    cases: Object.fromEntries(
      cases.map(({ name }) => [
        name,
        {
          pooledLatencyMs: stats(rounds.flatMap((r) => r.cases[name].timesMs)),
          perTrialMedianMs: rounds.map(
            (r) => stats(r.cases[name].timesMs).median,
          ),
          requestsPerSecondIncludingValidation: stats(
            rounds.map(
              (r) => r.cases[name].requestsPerSecondIncludingValidation,
            ),
          ),
        },
      ]),
    ),
    afterMemory: Object.fromEntries(
      ["serverRssBytes", "nativeHostRssBytes"].map((name) => [
        name,
        stats(rounds.map((r) => r.memoryAfter[name])),
      ]),
    ),
  };
}
await mkdir(dirname(output), { recursive: true });
await writeFile(output, JSON.stringify(results, null, 2) + "\n");
console.log(JSON.stringify(results.summary, null, 2));
console.log(`Saved raw samples to ${output}`);
