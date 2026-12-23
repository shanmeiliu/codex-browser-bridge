# JavaScript and Rust bridge comparison

These are historical v1 measurements. The [v2 multi-session transport](multi-session.md)
moves broker ownership to the native host; status now includes a socket round
trip. The current benchmark script supports v2, but no new performance result
is claimed here.

Measured 2026-12-20 on Apple M3, 8 logical CPUs, 16 GiB RAM, macOS 26.6.1 arm64
(Darwin 25.6.0), Node 24.14.1, rustc 1.96.0. Rust used the optimized release
build, official rmcp 3.16.0; JavaScript used the official MCP server SDK 2.6.0.
The identical Node MCP client SDK 2.6.0 drove both. These compare two complete
implementations and SDKs, not isolated programming-language performance.

## Reproduction and scope

```bash
cargo build --release --manifest-path rust/Cargo.toml --locked
node scripts/benchmark-runtimes.mjs \
  --trials 7 --samples 500 --warmup 50 --startup-trials 15 \
  --output artifacts/runtime-benchmark.json
env PLAYWRIGHT_BROWSERS_PATH=/private/tmp/cbb-browsers \
  node test/runtime-browser.e2e.mjs
```

The last command requires the existing Playwright Chromium installation, or an
equivalent `PLAYWRIGHT_BROWSERS_PATH` on another machine. No real browser profile
or registration is accessed. The benchmark currently uses macOS `sw_vers` and
`/bin/ps`; the production Rust implementation also targets Linux, but this
profiling script's environment collection is macOS-specific.

Startup used 15 fresh server/host pairs per implementation, alternating which
runtime came first. The MCP timer includes spawn and initialize; native-host
startup includes spawn, socket attachment and polling `browser_status` at
approximately 1 ms intervals. Tool discovery occurs between those two timers.
Filesystem caches were not flushed. These are fresh-process measurements, not
cold-machine starts. Fifteen samples are too few to characterize startup tails.

Warm measurements used seven fresh pairs per implementation, 50 untimed warm-up
calls per workload per pair, then 500 timed calls: 3,500 observations per
workload/runtime, 28,000 timed calls total. Runtime order alternated; workload
order rotated each trial. Each call completed before the next began. The timer
starts immediately before SDK `callTool` and ends on its resolution, so it
includes SDK framing, validation, child I/O, socket I/O and native-host work.
Every result was parsed and checked for exact fixture equality after its timed
interval. Throughput uses whole-loop wall time including those checks, and is
reported as the median across seven trials; it is not the inverse of pooled
median latency. Nothing was dropped as an outlier.

The call path for list/read is real MCP client → actual server → Unix socket →
actual native-host executable → simulated Chrome responder, then back. Status
ends at the server. All fixtures and client work are identical. The small read
has 1,000 ASCII text characters/10 controls; the large read has 50,000/100.
No DOM work, real Chrome native-port launch, network navigation, model reasoning
or approval wait is included in these latency numbers. The machine was not
isolated; thermals, CPU scheduling and background activity were uncontrolled.

## Results

All latency units below are milliseconds. Warm medians/p95s pool all 3,500 calls
per cell using nearest-rank percentiles; they are descriptive local observations,
not production SLOs.

| Workload             | Node median | Rust median | Node p95 | Rust p95 |
| -------------------- | ----------: | ----------: | -------: | -------: |
| Status (server only) |      0.0397 |      0.0390 |   0.0942 |   0.0528 |
| One shared tab       |      0.0951 |      0.0960 |   0.1508 |   0.1091 |
| Small read           |      0.1057 |      0.1206 |   0.1682 |   0.1351 |
| Large read           |      0.4064 |      0.4478 |   0.5914 |   0.4820 |

Rust median read latency was 14.1% higher for small and 10.2% higher for large
fixtures. Small-read per-trial medians overlapped (Node 0.1000–0.1380 ms,
Rust 0.1178–0.1279 ms). Rust p95 was lower in all four pooled sets. These do not
establish broader tail guarantees or identify whether SDK behavior, threading,
JSON work, scheduling or another component caused the differences.

| Workload       | Node calls/s | Rust calls/s |
| -------------- | -----------: | -----------: |
| Status         |       19,347 |       22,402 |
| One shared tab |        9,505 |       10,155 |
| Small read     |        8,659 |        7,717 |
| Large read     |        1,913 |        1,840 |

This synthetic responder has no human approval delay; these are single-client
local transport rates, not browser-action or website throughput.

| Fresh-process startup median  |     Node |    Rust |
| ----------------------------- | -------: | ------: |
| MCP initialize complete       | 85.88 ms | 2.60 ms |
| Native host observed attached | 26.29 ms | 2.95 ms |

The startup observations support a substantially smaller startup cost for the
Rust implementation on this machine. An already-running bridge does not pay
that cost again per call.

## Memory snapshots

`ps` reads were outside timed request loops, before and after each measured
trial. The values below are median final RSS across seven independent process
pairs, after all four workloads. They exclude the common driver/simulated
Chrome responder and are neither high-water marks nor unique physical-memory
footprints. Do not sum them and call the total unique RAM: pages can be shared.

| Process     |   Node RSS | Rust RSS |
| ----------- | ---------: | -------: |
| MCP server  | 194.67 MiB | 5.63 MiB |
| Native host |  59.73 MiB | 3.41 MiB |

These observations include runtime, heap/allocator retention and libraries. No
GC was forced, no heap profile was taken, and no leak or long-term growth claim
follows from one bounded workload. Both implementations keep one browser peer
and one active forwarded request; the Rust addition preserves those bounds.

## Real DOM correctness check

`test/runtime-browser.e2e.mjs` passed for Node/Node and Rust/Rust against real
Chromium using a disposable profile. It uses the actual SDK server, Unix socket
and native-host process. A Playwright adapter forwards native frames to the
real extension worker and routes its replies back. The worker performs actual
document-targeted script injection and reads/mutates a harmless HTTP fixture.
The test checks read, reject-without-execution, fill waiting for approval,
approved fill/click and reload revocation.

Only the Chrome `connectNative` port is adapted. To substitute for the toolbar
`activeTab` gesture unavailable in this headless test, a temporary extension
copy receives fixture-only localhost permission. The shipped manifest is
unchanged. This does not validate actual Chrome launching the registered Rust
native host in the user's signed-in profile. That installation remains Node.
This browser test is a correctness test and is excluded from speed measurements.

## Evidence and interpretation

The raw per-call samples are in ignored `artifacts/runtime-benchmark.json`.
The smaller [recorded result](benchmarks/runtime-2026-12-20.json) retains settings,
machine information, summaries, per-trial rates/memory, per-trial latency medians
and source/lockfile SHA-256 checksums for the measured implementations.
Those checksums describe commit `c03b870`, before publication metadata changes;
later license metadata does not retroactively change the measured inputs.

Rust's measured benefits here are startup, resident-memory snapshots and a
single native executable. There is no demonstrated warm median read-speed
improvement. Both implementations are already below half a millisecond median
for the measured local fixtures. Keep the JavaScript implementation available;
use the optional Rust runtime when those measured operational benefits matter.
The next acceptance step is the real registered Rust native host and toolbar
flow, followed by the actual target website. Do not infer Colab support from a
local DOM fixture or bridge-only benchmark.
