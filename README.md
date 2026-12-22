# Codex Browser Bridge

[![checks](https://github.com/shanmeiliu/codex-browser-bridge/actions/workflows/ci.yml/badge.svg)](https://github.com/shanmeiliu/codex-browser-bridge/actions/workflows/ci.yml)

A small Chrome extension and local MCP server that let Codex CLI read a tab you
choose to share and request clicks/text entry that you approve in the extension.
It works with your existing Chrome profile through Chrome's native messaging;
there is no hosted bridge, model API key or desktop-app requirement.

**Early prototype.** DOM text and ordinary controls, including open shadow roots
and same-origin frames, are supported; this is
not complete Claude-extension parity or a finished Colab automation tool.
No code has been installed in your Chrome profile merely by creating this repo.

## What it does

- Connects an official SDK MCP stdio server to an MV3 Chrome extension.
- Lists only explicitly shared tabs; reads bounded page text/control snapshots.
- Requests a click or text replacement using snapshot/element IDs.
- Requires popup approval by default; offers bounded sessions for selected controls.
- Revokes sharing on navigation/reload, close, disconnect or 15-minute expiry.
- Keeps one request active at a time; no unbounded action queue.

No cookies, browser history, password extraction, `debugger` access, broad
website permissions or arbitrary JavaScript evaluation. Page content is
untrusted input and can still contain private information: share only the
intended tab. Results enter the MCP client's context/model-provider workflow.

## Requirements

- Chrome 116+ on macOS or Linux; Node.js 24+ for the JavaScript bridge.
- Codex CLI or another local stdio MCP client.
- Local development installation using Chrome's **Load unpacked**.

Dependency policy: every locked npm version must be at least **14 days old**.
Project configuration disables install scripts. Before installation run
`node scripts/check-dependency-age.mjs`, then `npm ci --ignore-scripts`.
CI checks the complete lockfile, including transitives. See
[dependency policy and audit findings](docs/dependency-policy.md) for limits,
the DOMPurify patch override and the distinction between release age and safety.

An optional [Rust bridge](docs/rust-bridge.md) provides both the MCP server and
native host as one executable. The extension stays JavaScript. Both local
implementations remain available and use the same browser permission flow.
The [measured runtime comparison](docs/runtime-benchmark.md) covers startup,
warm local-call latency, throughput, RSS and disposable Chromium correctness.

The initial MV3/activeTab approach was informed by an existing extension;
no code or business logic was copied. See the
[implementation plan](docs/plan.md) and [architecture](docs/architecture.md).

## Install locally

The steps below install the JavaScript implementation. For the Rust build and
opt-in setup preview, see [Rust bridge setup](docs/rust-bridge.md).

### 1. Install Node dependencies

```bash
git clone https://github.com/shanmeiliu/codex-browser-bridge.git
cd codex-browser-bridge
npm ci
npm run check
npm test
```

There is no bundler or extension build step. The `extension/` folder is the
unpacked extension. Runtime dependencies are the official MCP server SDK and
Zod; client SDK/jsdom/Playwright are development dependencies.

### 2. Load the extension

Open `chrome://extensions`, enable **Developer mode**, choose **Load unpacked**,
and select this repository's `extension/` directory. Pin **Codex Browser Bridge**.
Copy its 32-character extension ID from that page.

### 3. Preview, then register its native host

Replace `YOUR_EXTENSION_ID` with that exact ID:

```bash
npm run setup -- --extension-id YOUR_EXTENSION_ID
```

Default behavior is **preview only**. It prints the launcher, manifest paths
and MCP command without writing files or editing Codex settings. Review it,
then explicitly install:

```bash
npm run setup -- --extension-id YOUR_EXTENSION_ID --install
```

Installation creates two user-level files: the native-host launcher under
`~/.local/share/codex-browser-bridge/` and a Chrome native-host manifest under
`~/Library/Application Support/Google/Chrome/NativeMessagingHosts/` on macOS
(or `~/.config/google-chrome/NativeMessagingHosts/` on Linux). The manifest
allows only this extension ID. No administrator privileges are required. The
installer refuses overwriting different existing files.

Do this after placing the repository at its final location. Moving it or
changing Node's executable location requires reviewing/recreating registration.
Only normal Google Chrome is covered by this installer; other Chromium browser
registration paths and Windows support are future work.

### 4. Configure the MCP server for your CLI

Official OpenAI documentation supports local stdio servers and trusted-project
MCP configuration: [MCP configuration](https://learn.chatgpt.com/docs/extend/mcp).
A project-scoped configuration avoids changing your user-wide defaults.

In the **trusted project where you use Codex**, merge this table into its
`.codex/config.toml`; do not replace existing configuration. Adjust the absolute
path for your machine, and use the exact Node executable printed by setup if
`node` is unavailable in the CLI's PATH:

```toml
[mcp_servers.browser_bridge]
command = "node"
args = ["/absolute/path/to/codex-browser-bridge/src/server.mjs"]
tool_timeout_sec = 90
```

Restart Codex in that project and use `/mcp` to check the server. Codex starts
the server; do not run a second `npm start` server on the same socket. This
repository does not automatically edit any Codex configuration.

Alternatively, user-wide registration is an explicit opt-in command:

```bash
codex mcp add browser-bridge -- node /absolute/path/to/codex-browser-bridge/src/server.mjs
```

That command changes your user-level MCP configuration. For interactive
approval, also configure that server's `tool_timeout_sec = 90` so the client
allows the 60-second approval window. Use either configuration approach,
not duplicate entries launching competing servers.

### 5. Connect and share a tab

Once the CLI server is running, click the extension icon and **Connect**. On
the intended page, open the popup again and click **Share this tab**. That
explicit browser interaction supplies Chrome's temporary `activeTab` access.

Ask Codex to call `browser_status`, then `browser_list_tabs` and
`browser_read_tab` for the returned grant ID. No special `@Chrome` integration
or desktop extension is involved: these are ordinary MCP tools in the CLI.

A click/fill request sets badge **1**. Open the popup, inspect the target and
exact text, then **Approve once** or **Reject** within 60 seconds. A completed
mutation consumes its snapshot, so the agent must read again before another
action. Navigation/reload requires sharing the new document again.

## Test on a harmless page first

```bash
node scripts/fixture.mjs
```

Open the printed local URL in Chrome and share it. Suggested Codex task:

> Use browser_bridge to read the tab I shared. Request filling “Message” with
> “Hello from Codex”, wait for my approval, read again, then request clicking
> “Show message” and wait for approval. Read the resulting page text.

Reject the first request once to check that nothing changes. Then approve a
fresh request. Confirm that revoking access or reloading the tab makes further
reads fail until it is shared again. No credentials or external service needed.

## Continuous approval sessions

To reduce repeat prompts, share a tab, then choose **Review this tab’s controls**
in the popup. Select up to 20 control/action pairs and approve them for up to
10 minutes and 50 actions. The **AUTO** badge shows an active session; use
**Stop all sessions** to stop it. New or changed controls still ask. Code editors,
forms, links and recognized sensitive actions remain individually approved in
this selected-control mode.
Only select controls whose behavior you trust: a page can attach unexpected
effects to clicks or input events. See [session limits and safeguards](docs/session-approval.md).

For Colab, explicit chat permission to edit and execute cells can instead
authorize `browser_start_notebook_session` on one already shared notebook,
without another popup click. It allows Monaco editing and **Run cell** for
up to ten minutes/50 actions. **Stop all sessions** remains available. The
bridge trusts the local client to convey your permission; it cannot verify
chat history. Cell execution can access the runtime's files, network and
mounted resources. See [scope and trust boundaries](docs/session-approval.md#chat-authorized-colab-notebook-sessions).

## MCP tools and limits

| Tool                             | Behavior                                                                 |
| -------------------------------- | ------------------------------------------------------------------------ |
| `browser_status`                 | Connection status without reading page data                              |
| `browser_list_tabs`              | Metadata for user-shared tabs only                                       |
| `browser_read_tab`               | Visible text, open roots/same-origin frames, controls and diagnostics    |
| `browser_click`                  | Click after individual or selected-control session approval              |
| `browser_fill`                   | Approved text replacement in ordinary fields or supported Monaco editors |
| `browser_start_notebook_session` | Start bounded Colab edit/run mode after explicit chat authorization      |
| `browser_stop_notebook_session`  | Stop that notebook's session; running code is not interrupted            |

Eight shared tabs maximum. Read output is bounded to 50,000 text characters
and 100 controls, trimmed further to 200,000 UTF-8 JSON bytes when needed;
framed messages are capped at 256 KiB. Fill text is capped
at 10,000 characters. One native connection/MCP server at a time; broker
requests time out after 65 seconds. Cancellation disconnects the bridge and
clears grants/pending approvals. An already approved/started action cannot be
rolled back by cancelling its response; inspect the page before retrying.

The reader reports open-shadow-root counts, accessible/inaccessible frames and
scan-limit diagnostics. See [page inspection](docs/page-inspection.md) for
context validation, resource bounds and the remaining Colab limitations.

Clicks dispatch a fixed synthetic `mousedown`, `mouseup`, then `click`
sequence, checking the captured target between events. If an earlier event
removes or changes the target (for example, a menu closes), dispatch stops and
returns `completed: false`, `requiresInspection: true` and `dispatchedEvents`.
Read the page before deciding what happened; do not automatically retry.
Even `completed: true` confirms dispatch, not application success or a trusted
browser gesture. Individual approval is the default; selected eligible controls
can use an explicitly approved [continuous session](docs/session-approval.md).

The reader traverses up to 512 open shadow roots and 20,000 nodes, with at most
16 nested shadow/frame boundaries. It reports truncation rather than silently
claiming a complete page. Large panels can still consume the text/control budget.

### Colab acceptance status

On an explicitly shared notebook, the updated click sequence opened the Runtime
menu, and a subsequent read captured the runtime settings dialog across 160
open roots without truncation. The dialog-opening action returned an error
despite opening it; this prompted explicit partial-dispatch results, now covered
by disposable-browser tests. After reloading, a live Colab recheck returned
`completed: false`, `requiresInspection: true` and dispatched events
`mousedown`, `mouseup`; reading again confirmed the dialog had opened across
165 open roots without truncation. Cancel closed it, and a follow-up read
confirmed the GPU runtime remained connected. Colab's UI reported a T4.

**Colab source editing is verified; execution is a separate action.** The bridge
supports full-source replacement for detected Monaco editors exposing the public
`window.monaco.editor.getEditors()` API. It checks model readback against the
approved text and fails explicitly if that API is unavailable. Real Monaco
0.58.0 is tested in disposable Chromium through both bridge runtimes. A live
approved edit in the shared Colab notebook returned exact model verification
for a harmless 37-character cell, confirmed by a fresh page read. A separately
approved Run reconnected to T4 and produced the expected printed output. Other sites
may not expose this API. There is no automatic execution or
textarea fallback; never run a cell after an unverified edit. See
[editor input](docs/editor-input.md) for scope and the page-world trust limitation.
The [live environment check](docs/colab-environment.md) confirmed a Tesla T4
with 15,360 MiB VRAM, CUDA toolkit 13.0.88, about 12 GiB host RAM and no Rust
toolchain on PATH. No model download or WeightForge GPU benchmark has run.

## Development and checks

```bash
npm run check
npm test
# Optional actual Chromium DOM smoke, using a disposable profile:
npx playwright install chromium
npm run test:browser
# Full browser DOM checks through both local runtimes (build Rust first):
cargo build --release --manifest-path rust/Cargo.toml --locked
node test/runtime-browser.e2e.mjs
```

The browser smoke test adds **fixture-only** host access to a temporary copy
and simulates its native port; the shipped manifest remains `activeTab` only.
The separate integration test exercises the actual MCP server, Unix socket and
native host process with a simulated extension. Together these tests do not
replace manually checking real Chrome native-host registration and toolbar
permission grants. See [validation](docs/validation.md) for actual results.

Tests use no Google account or live Colab notebook. Screenshots go to ignored
`artifacts/`. CI runs syntax/manifest checks and ordinary tests; real-browser
installation/acceptance remains separate.

## Troubleshooting and removal

- **Native host not found / exited:** verify the extension ID and previewed
  registration paths; start the MCP server before connecting. Chrome launches
  the host using the Node executable recorded at installation.
- **Cannot start bridge / address in use:** only one MCP instance can run.
  Stop the existing session first. After an unclean crash, inspect whether
  another process still uses `~/.local/share/codex-browser-bridge/bridge.sock`
  (for example, `lsof` that exact path). Remove only a confirmed stale socket.
  The bridge deliberately does not unlink another process's endpoint.
- **Snapshot changed / page inaccessible:** read again, or share the current
  document again after a reload/navigation. Chrome-restricted pages and
  incognito tabs are intentionally unsupported.
- **Click/fill does not drive the site:** ordinary controls in the main document,
  open shadow roots and accessible same-origin frames are supported. Closed
  roots, cross-origin frames, canvas editors, trusted-user-gesture
  APIs, file uploads, keyboard shortcuts and dropdown selection are future
  work. Monaco editors without the supported public API are rejected.
- **Remove:** stop the Codex session, disconnect/remove the extension at
  `chrome://extensions`, and remove the exact native manifest/launcher printed
  by setup after reviewing their paths. Remove the MCP table/registration you
  added. Keep the source tree if you want to continue development.

## Next milestone

Prepare the separate WeightForge Rust/CUDA probe for the verified Colab
environment, preserving explicit approval for editing and running cells.
WeightForge's CUDA probe is separate work; this extension alone does not turn
its Apple Metal backend into a Colab-compatible NVIDIA backend.

## License

[MIT](LICENSE). The extension is an experimental development tool, distributed
as source; no Chrome Web Store or npm package publication is implied.
