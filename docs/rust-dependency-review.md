# Rust dependency review — 2026-12-21 UTC

The initial findings below are historical. The completed dependency updates and
remaining maintenance warning are recorded in the remediation section at the end.

This review covers the bridge and the separate local WeightForge project before
continuing the Colab CUDA experiment. Dependencies were inspected without
changing manifests or lockfiles. No remote build, model transfer, global tool
installation, commit or push was performed during this review.

## Result

| Lockfile                                         | Registry versions | Vulnerability matches | Other advisory warnings                           | Versions under 14 days | Yanked versions |
| ------------------------------------------------ | ----------------: | --------------------: | ------------------------------------------------- | ---------------------: | --------------: |
| Bridge `rust/Cargo.lock`                         |                78 |                     0 | None                                              |                     16 |               0 |
| WeightForge `Cargo.lock`                         |               202 |                    11 | `rustix`, Tokio unsoundness; `paste` unmaintained |                      0 |               4 |
| WeightForge `experiments/cuda-smoke/Cargo.lock`  |               189 |                    11 | `rustix` unsoundness; `paste` unmaintained        |                      0 |               4 |
| WeightForge `experiments/metal-probe/Cargo.lock` |               242 |                    11 | `rustix`, Tokio unsoundness; `paste` unmaintained |                      0 |               4 |

Counts refer to whole lockfiles, including optional and platform-specific
dependencies. Eleven matches means eleven advisories across two crate versions,
not eleven proven exploitable paths. The same matches recur in each WeightForge
lockfile; they are not separate underlying vulnerabilities. Zero matches does
not establish that a package is safe or free of undisclosed issues.

The earlier npm age/advisory review applies to npm only. The earlier CUDA
metadata review covered only 42 newly resolved versions. Neither established
that these full Rust dependency graphs met the same requirements.

## Findings and current exposure

- **`serde_json` 1.0.151:** three advisories, fixed by 1.0.157 or later:
  [stack exhaustion parsing `Value`](https://rustsec.org/advisories/RUSTSEC-2026-0650.html),
  [validation bypass deserializing `RawValue` from a map](https://rustsec.org/advisories/RUSTSEC-2026-0649.html),
  and [invalid UTF-8 in boolean-map-key errors](https://rustsec.org/advisories/RUSTSEC-2026-0659.html).
  WeightForge parses a local model configuration into `Value`; its HTTP endpoint
  uses a typed string/string-array request and a 128 KiB body limit. No direct
  `RawValue` or boolean-keyed map use was found in project source. This reduces
  exposure to some paths but is not a complete transitive reachability proof.
- **`zip` 8.6.0, through Candle 0.11.0:** eight advisory matches. Six concern
  archive extraction, permissions or inconsistent headers; the remaining two
  require the `legacy-zip` or `aes-crypto` feature. Those features are disabled
  in the inspected CPU and Linux CUDA graphs. WeightForge's model loader uses
  safetensors, not ZIP extraction; the smoke test loads no files. Candle also
  contains ZIP-based NumPy/pickle readers, so this is still a dependency risk
  to track. No reachable project call to ZIP extraction was identified.
  See [the official ZIP advisory list](https://rustsec.org/packages/zip.html).
  The combined patched version floor is 9.0.5, and header consistency checking
  requires an explicit opt-in where that extraction API is used. Candle declares
  ZIP 8.6.0: a normal lockfile patch update cannot select major version 9.
- **`rustix` 1.1.5:** [extended-attribute buffer unsoundness](https://rustsec.org/advisories/RUSTSEC-2026-0486.html),
  fixed in 1.1.6. Pulled in by safetensors → tempfile, and additionally by
  cudaforge → which during CUDA builds. No affected extended-attribute calls
  were found in project source or the inspected safetensors/cudaforge/which
  source. This was a targeted source search, not whole-program analysis.
- **Tokio 1.53.2:** [Unix `AsyncFd` constructor unsoundness](https://rustsec.org/advisories/RUSTSEC-2026-0386.html),
  fixed in the 1.53 branch by 1.53.3. Present in WeightForge and the Metal
  experiment; absent from the CUDA smoke lockfile. No direct `AsyncFd` use was
  found in WeightForge source; indirect use was not exhaustively established.
- **`paste` 1.0.15:** [unmaintained](https://rustsec.org/advisories/RUSTSEC-2024-0436.html).
  This is a maintenance warning, not a demonstrated exploit. It is a transitive
  procedural macro; replacing it requires upstream dependency compatibility.
- **Yanked WeightForge versions:** `pin-project-lite` 0.2.17, `serde` 1.0.229,
  `serde_core` 1.0.229 and `serde_derive` 1.0.229 occur in all three lockfiles.
  The registry supplied no yank reason for these versions. Upstream's
  [pin-project-lite changelog](https://github.com/taiki-e/pin-project-lite/blob/main/CHANGELOG.md)
  explains its yank as correctness/soundness fixes in 0.2.19. Do not infer
  malware from a yank. Cargo can continue using a yanked version already
  recorded in a lockfile, so `--locked` alone does not reject it.

The eight ZIP IDs are RUSTSEC-2026-0548, -0429, -0367, -0368, -0546, -0547,
-0369 and -0545. No advisory matches were reported for the inspected Candle,
cudarc or cudaforge versions themselves by this database snapshot.

## Release age

All 319 unique registry name/version pairs across the four lockfiles were
queried through the official crates.io version API. All requests succeeded;
all registry checksums matched their lockfile checksums. No WeightForge
version was younger than fourteen days at the check time.

The bridge's exceptions, with approximate ages rounded to two decimals, were:

| Crate                             | Version | Approximate age in days |
| --------------------------------- | ------- | ----------------------: |
| getrandom                         | 0.4.4   |                   13.88 |
| indexmap                          | 2.15.0  |                    9.09 |
| jiff / jiff-core / jiff-static    | 1.1.1   |                   12.06 |
| libc                              | 0.2.192 |                    1.13 |
| mio                               | 1.2.6   |                    9.44 |
| rmcp                              | 3.16.0  |                    3.32 |
| serde / serde_core / serde_derive | 1.0.230 |                   12.22 |
| socket2                           | 0.6.7   |                    9.26 |
| tokio                             | 1.55.0  |                    0.34 |
| tracing                           | 0.1.45  |                    6.28 |
| tracing-attributes                | 0.1.32  |                    9.45 |
| tracing-core                      | 0.1.37  |                    9.47 |

Fifteen occur in the macOS normal/build dependency graph. `jiff-static` was
locked but absent from that graph. The Rust bridge therefore does **not** meet
the user's requested waiting period if applied to Rust as well as npm.
No automated Cargo age gate is currently installed in this repository.

Candidate fixes `serde_json` 1.0.157, Tokio 1.53.3, `rustix` 1.1.6 and ZIP
9.0.5 are non-yanked and individually over fourteen days old at check time.
This does not approve their complete newly resolved graphs: every resulting
transitive version must be checked again before building. In particular,
simply updating to the newest Serde family would currently introduce
under-fourteen-day releases.

## Build-time and CUDA trust

`cargo tree --locked --offline` for Linux x86_64 with the smoke manifest's
`cuda` feature selects 145 registry versions. Their package targets include
29 build scripts and 15 procedural-macro crates, with some overlap. These
execute code during compilation and are not sandboxed by Rust's type system.
Metadata alone includes optional dependencies, so the active `cargo tree`
was used to filter this inventory. In particular, cudarc 0.17.8 and ug-cuda
are locked but inactive; cudarc 0.19.8 is active.

A targeted read of Candle's kernel build script, cudarc 0.19.8's build script
and cudaforge 0.1.2 found expected `nvcc`/`nvidia-smi` invocations and native
library linking. Cudaforge can fetch external Git dependencies when configured;
the inspected Candle kernel builder does not request them. This limited
inspection is not a malware audit. CUDA also trusts NVIDIA's compiler,
libraries and driver, outside RustSec's Cargo coverage. Unsafe FFI and GPU
kernels remain outside ordinary safe Rust memory guarantees.

308 locally cached `.crate` archives were hashed against registry checksums,
with no mismatches. Eleven other locked versions were not cached and were
not downloaded just to inspect their archives. This checks archive integrity,
not extracted source directories, maintainer intent or independent provenance.

## Method and reproduction

Tool: official Apple Silicon cargo-audit 0.23.0, released 2026-11-10, downloaded
from [RustSec's release](https://github.com/rustsec/rustsec/releases/tag/cargo-audit%2Fv0.23.0)
into a temporary directory. Its archive matched GitHub's published SHA-256:
`84101204e5b8013c9a8d7251766aebdef3e7fa1a3ef040cde44d65b48b8c4056`.
The tool was not installed globally. A same-provider checksum is an integrity
check, not independent publisher verification.

The [official RustSec database](https://github.com/RustSec/advisory-db) was
freshly cloned at commit `6fe4086e32f60eab01f048dee05c271c9b681994`
(2026-12-20T22:22:42Z), containing 1,667 advisories. Unfiltered, whole-lockfile
scans used:

```bash
# Run outside project directories, using the verified binary and DB paths.
cargo-audit audit --no-fetch --no-yanked --db /path/to/advisory-db \
  --file /path/to/project/Cargo.lock --json
```

`--no-yanked` avoids Cargo index updates during this advisory pass. Yanked
status, publication times and checksums were checked separately for every
registry version at `https://crates.io/api/v1/crates/{name}/{version}`.
The metadata pass began at 2026-12-21T03:52:45Z. No advisories were
ignored. Each WeightForge scan exited 1; the bridge scan exited 0. No build
or application tests were required or run for this documentation-only review.

Lockfile SHA-256 values:

| Lockfile    | SHA-256                                                            |
| ----------- | ------------------------------------------------------------------ |
| Bridge      | `59627fd85ab57aa6afb9ff03cbd312d5f42e2b2e586cfe5fd0316ee0aef4bff9` |
| WeightForge | `15a49e3e88870c9b468cfaf81da24d378bd5bad7a4867651ca3176352e9f4889` |
| CUDA smoke  | `0c27db1d83532c8e01b4e5d0526135dfa0e1f75ef097a9c797e7b55f54dab91e` |
| Metal probe | `5c9c0fed6be530d71ec065d7a6cfac3d0befb528d4afcc35195a1714bd250605` |

## Follow-up recommended by the initial scan

Before continuing GPU compilation, prepare targeted compatible updates for
JSON, Tokio, rustix and yanked versions; review the complete resolved graphs
against the age rule and RustSec again. Resolve the ZIP major-version issue
through an upstream-compatible Candle release or a separately reviewed narrow
patch. Do not suppress the findings to produce a passing scan.

For the optional bridge, select and test an older compatible RMCP/Tokio graph
or wait until releases meet the requested age. Keep the current Node bridge
configuration unchanged. Add a Cargo lockfile age/advisory check in a separate
implementation step; Rust's memory safety does not remove supply-chain risk.

## Remediation completed — 2026-12-21 UTC

The user authorized fixes after the initial review. The bridge now pins RMCP
3.12.1, an eligible older release, with Tokio 1.54.1, Serde 1.0.228 and eligible
transitive versions in its lockfile. The complete resolved graph was checked
again, including new SHA-2 build dependencies introduced by the RMCP downgrade.
Age checks were completed before compiling the resolved dependencies.

WeightForge and both experiments now pin upstream Candle 0.11.1, which supports
ZIP 9 without a local fork. ZIP is locked to 9.9.0; serde_json is 1.0.157,
rustix 1.1.6, Tokio 1.54.1 where present, and Serde 1.0.228. The yanked
pin-project-lite version was replaced by 0.2.19 where present. Application
source, production device selection and numerical tolerances were preserved.

| Lockfile    | Registry versions | Vulnerability matches | Unsoundness warnings | Yanked | Under 14 days |
| ----------- | ----------------: | --------------------: | -------------------: | -----: | ------------: |
| Bridge      |                86 |                     0 |                    0 |      0 |             0 |
| WeightForge |               215 |                     0 |                    0 |      0 |             0 |
| CUDA smoke  |               177 |                     0 |                    0 |      0 |             0 |
| Metal probe |               223 |                     0 |                    0 |      0 |             0 |

All 282 unique registry versions across these lockfiles passed the complete
publication-age, yank and checksum review. All four RustSec rescans exited
successfully using the database snapshot described above; no advisory was
ignored. The three WeightForge graphs retain the **paste 1.0.15 unmaintained
warning**. It has no compatible maintained release in the current transitive
graph. A local macro shim or broad dependency fork was not introduced merely
to remove this warning. Track upstream migration separately.

The bridge adds `scripts/check-cargo-dependency-age.mjs`, a metadata-only
checker with no npm dependencies. It accepts additional lockfile paths and
fails for young/yanked versions, mismatched registry checksums, unsupported
sources, malformed supported fields or registry errors. It deliberately
parses the supported Cargo-generated v4 format rather than general TOML.
Four regression tests cover parsing, rejected inputs, exact fourteen-day
boundaries and unsafe/unknown metadata.

The Rust CI job now runs that checker, then checksum-verifies and executes
official cargo-audit 0.23.0 against a freshly fetched RustSec database before
compilation. It rejects advisory warnings too. The Linux archive SHA-256 is
`b77993532b253fcbf550996d7716465ec3d734d4e74e7f87bfb65a19add0fb59`,
checked against the official release API. The corresponding macOS scanner and
the age checker ran locally; the updated hosted CI workflow has not run yet.
No global scanner installation or browser/native-host configuration was changed.

Validation:

- Bridge: fmt, Clippy with warnings denied, seven Rust tests, release build,
  all 27 JavaScript tests and all 12 Node/Rust interoperability checks passed.
  Chrome/native messages are simulated in the interoperability tests; a real
  signed-in browser profile was not used for automated tests.
- WeightForge: fmt, all-target/all-feature Clippy with warnings denied,
  18 lightweight tests, release binaries/examples and both separately enabled
  real-model tests passed. Both GPU experiment manifests passed fmt and Clippy
  for their available Mac configurations. The CUDA smoke CPU release passed
  with maximum absolute error `5.960464477539063e-8`; CUDA execution is pending.
- The updated WeightForge executable passed all 13 saved official-reference
  cases, with exact token IDs and 1,024-dimensional normalized outputs.
  Maximum component error was `8.903443813323975e-7`, below the unchanged
  `1e-4` tolerance; minimum cosine was `0.9999999999891535`. Ordered sequential
  batches of sizes 1/2/4/8 exactly matched independent singles, including the
  4,096-token batch boundary. References were reused, not regenerated.
- Real WeightForge CLI/HTTP checks passed, including validation, repeated
  requests, health/model listing, 429 overload and graceful shutdown. Metal
  GPU execution was not rerun; no new performance claim is made.

WeightForge's local `docs/dependency-security.md` and
`docs/dependency-verification-2026-12-21.json` retain its details. Its prior
compressed Colab transfer describes the old lockfile and must be regenerated
before remote compilation. No large model download or remote build occurred.

Updated lockfile SHA-256 values:

| Lockfile    | SHA-256                                                            |
| ----------- | ------------------------------------------------------------------ |
| Bridge      | `e63850279aee2cc8952eb63d80468bc8ad24326ac6338d7dfe198166e74f5d85` |
| WeightForge | `9ce1cc03bb523af4ebecacdba8560fb770bba0518a0219a02e59f0eae3385237` |
| CUDA smoke  | `8af89376544880384be4150fe7703810dd6888fd3b2094f47d44c47e82407ac8` |
| Metal probe | `2b2a0233b8d342695220611a55196b659a15bce3edf1e6688f7381dc447c20bb` |
