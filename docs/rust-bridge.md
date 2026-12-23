# Optional Rust bridge

Current transport: the native-host mode owns the private v2 broker; each serve
process is an independent MCP client. Up to eight clients can connect without
socket collisions. See [multi-session ownership and migration](multi-session.md).
Historical test and performance notes are dated below; the current architecture
is described in [architecture](architecture.md).

The Rust implementation is an addition to the working JavaScript bridge. It
does not replace the extension or switch a user's installed native host/MCP
configuration. It provides a single executable with two modes:

- `codex-browser-bridge-rs serve`: local MCP stdio server.
- `codex-browser-bridge-rs native-host`: Chrome native messaging host.

Both modes can run without Node. Node is still used by the development tests
and optional setup script. The JavaScript server and native host remain supported
and may be paired with either Rust component. The Chrome extension continues
using JavaScript because it directly calls browser APIs and accesses the DOM;
WebAssembly would still require JavaScript bindings here.

## Build and test

Run from the repository root:

```bash
node scripts/check-cargo-dependency-age.mjs
cargo fmt --manifest-path rust/Cargo.toml --check
cargo clippy --manifest-path rust/Cargo.toml --all-targets --locked -- -D warnings
cargo test --manifest-path rust/Cargo.toml --locked
cargo build --release --manifest-path rust/Cargo.toml --locked
npm run check
npm test
node test/rust-interop.mjs rust/target/release/codex-browser-bridge-rs
```

The metadata check rejects young or yanked locked crates and checksum
mismatches before compilation. CI also runs RustSec; see the
[dependency policy](dependency-policy.md) and [Rust review](rust-dependency-review.md)
for the audit commands, results and remaining upstream maintenance warning in
the separate WeightForge project.

The official [Rust MCP SDK](https://github.com/modelcontextprotocol/rust-sdk)
`rmcp` is pinned to 3.12.1 with default features disabled and only server/stdio
features enabled. Tokio handles local asynchronous I/O. Other direct dependencies
are serde_json, tokio-util, futures-util, uuid and rustix (safe UID lookup);
tempfile is test-only. Exact versions are tracked in `rust/Cargo.lock`.
The application forbids unsafe Rust. Rust 1.88+ is declared by the package;
local validation used 1.96.0, not the minimum toolchain.

## Wire compatibility and resource limits

Both implementations expose seven tools, including notebook-session start/stop.
Framing remains four-byte little-endian lengths and bounded UTF-8 JSON (256 KiB).
The v2 protocol adds a welcome, host-assigned client IDs, extension ownership
handshake and client lifecycle events. Neither runtime forwards browser work
before the extension confirms v2 support. Malformed client input closes that
client; malformed browser replies fail the shared host closed.

The native host serves eight MCP clients but one browser operation globally.
A semaphore bounds work per Rust client; competitors receive busy errors.
Each request gets a native-host-generated correlation UUID. Unknown browser
response IDs do not complete it. The private state directory must belong to
the current user and be an ordinary directory (not a symlink); directory/socket
modes are 0700/0600. Existing endpoints are never replaced.

Cancellation, timeout or dropping an unfinished MCP handler closes that
client's socket. The extension revokes only its owner's grants and pending
approval; unrelated owners retain access. Capacity remains occupied until the
browser acknowledges cancellation. If it never replies within 65 seconds,
the host exits and revokes all browser access. A normal rejection returns a
tool error and keeps the client usable. Framed reads retain partial bytes
across async selection.

The extension still enforces exact-document targeting, 15-minute grants,
60-second approval deadlines, fresh snapshot/element IDs and exact-text approval.
The Rust server independently validates UUIDs, element IDs and fill-text limits
(10,000 UTF-16 code units to match JavaScript). Browser results carry the same
untrusted-data marker. An approved action can finish before cancellation arrives;
cancellation cannot undo a browser action.

SIGINT, SIGTERM and Chrome EOF close the native-host listener and remove its
owned socket. MCP EOF closes only that client.
Existing socket paths are never removed during startup. On macOS, Tokio's
blocking stdin read may survive cancellation, so the executable bounds runtime
shutdown to 100 ms after its async cleanup and exits. Logs go only to stderr.

## Opt-in configuration

To try only the Rust MCP server, an existing JavaScript native host can remain
registered. In the trusted project's MCP entry, use the absolute executable:

```toml
[mcp_servers.browser_bridge]
command = "/absolute/path/to/codex-browser-bridge/rust/target/release/codex-browser-bridge-rs"
args = ["serve"]
tool_timeout_sec = 90
```

This is an example, not a configuration change made by the Rust addition.
Multiple serve processes can connect to the same v2 native host. Call status
for each client ID and assign tabs explicitly; no grant is inherited after a
restart. Both components must support v2.

For a fully Rust local runtime, preview a native-host launcher that invokes
`native-host` mode:

```bash
node scripts/setup.mjs --extension-id YOUR_EXTENSION_ID --runtime rust
# After reviewing the preview, on a fresh registration:
node scripts/setup.mjs --extension-id YOUR_EXTENSION_ID --runtime rust --install
```

Without `--runtime rust`, setup still uses Node. Preview is always read-only.
Install requires the release executable to exist and be executable before
creating registration files. Changing an existing Node registration is refused:
the setup script never silently overwrites a different launcher. A deliberate
migration requires stopping/disconnecting the old bridge, preserving the old
launcher, then reviewing and installing the new one. Restore that launcher and
the Node MCP command to roll back. No migration has been performed on the user's
active setup during this addition.

## Validation on 2026-12-20

Machine: Apple M3, macOS 26.6.1 arm64, Rust 1.96.0, Node 24.14.1.
Release build succeeded; executable was approximately 4.0 MiB (not a memory
or performance measurement). There is no speed or memory-improvement claim.

- Seven Rust tests pass: bounded/fragmented native frames and Unicode;
  input validation; socket ownership/permissions and collision/symlink refusal;
  response correlation, busy rejection and second-peer refusal; malformed reply
  disconnect; timeout and dropped-handler disconnect.
- All four server/host combinations pass the same real MCP SDK-client tests:
  Node/Node, Node/Rust, Rust/Node and Rust/Rust. The original checks covered discovery of the five
  tools, disconnected errors, successful read framing, invalid UUID rejection,
  browser rejection forwarding, busy errors, client cancellation closing the
  native host, legacy `2025-06-18` initialization, EOF cleanup and SIGTERM before
  initialization. This is 12 interop checks in total.
- The Chrome side of these interop tests is simulated. The existing disposable
  Chromium test separately exercises real extension worker/DOM behavior with a
  simulated native port. The unchanged extension has also successfully read a
  user-shared page through the installed JavaScript bridge.

Linux checks and the four-way matrix are configured in
[GitHub Actions](https://github.com/shanmeiliu/codex-browser-bridge/actions/workflows/ci.yml).
See the workflow for current run results. Windows/other browsers are unsupported.
No real-profile Rust connection or approved browser mutation is claimed.

For measured startup, warm latency, throughput and RSS, see the subsequent
[runtime comparison](runtime-benchmark.md). Its additional disposable Chromium
test exercises real DOM reads and approval-gated actions through both actual
local components, with an explicitly adapted Chrome native port.

The next acceptance step is an explicitly chosen Rust installation and a
harmless real-browser fixture test for approved/rejected actions and disconnect.
Keep the current JavaScript setup available until that passes. Colab editor
support beyond open roots/same-origin frames, trusted clicks, keyboard actions and file
upload remain separate work.
