# Codex Browser Bridge: Chrome Extension and MCP Server

[![checks](https://github.com/shanmeiliu/codex-browser-bridge/actions/workflows/ci.yml/badge.svg)](https://github.com/shanmeiliu/codex-browser-bridge/actions/workflows/ci.yml)

**Browser automation for Codex CLI in your existing Chrome browser.** Codex
Browser Bridge is an open-source Chrome extension and local Model Context
Protocol (MCP) server. Share a specific tab, let your coding agent inspect it,
and approve clicks or text entry. Node.js and optional Rust bridges use Chrome
native messaging, with no hosted bridge, model API key or desktop app required
by the bridge itself.

Independent community project; not an official OpenAI extension.

[Help choose the demo narration: Bella, Heart or Emma](https://shanmeiliu.github.io/codex-browser-bridge/)
— three short samples generated locally with Kokoro. See
[generation and hosting details](docs/voice-samples.md).

[Install the Chrome extension and MCP server](#install-locally) ·
[Use the Rust runtime](docs/rust-bridge.md) ·
[Connect multiple MCP clients](docs/multi-session.md) ·
[Read the architecture](docs/architecture.md)

**Early prototype.** DOM text and ordinary controls, including open shadow roots
and same-origin frames, are supported; this is
not complete Claude-extension parity or a finished Colab automation tool.
No code has been installed in your Chrome profile merely by creating this repo.

## What it does

- Connects an official SDK MCP stdio server to an MV3 Chrome extension.
- Supports up to eight MCP client sessions through one native-host broker.
- Lists only tabs explicitly assigned to that session; reads bounded snapshots.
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
node scripts/check-dependency-age.mjs
npm ci --ignore-scripts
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
one MCP client per configured connection. Independent clients can connect
to the same browser broker. Conversations sharing a client are not isolated
from one another. This repository does not automatically edit Codex
configuration. See [multi-session setup and limits](docs/multi-session.md).

Alternatively, user-wide registration is an explicit opt-in command:

```bash
codex mcp add browser-bridge -- node /absolute/path/to/codex-browser-bridge/src/server.mjs
```

That command changes your user-level MCP configuration. For interactive
approval, also configure that server's `tool_timeout_sec = 90` so the client
allows the 60-second approval window. Use either configuration approach,
not duplicate entries for the same tool in one conversation.

### 5. Connect and share a tab

Click the extension icon and **Connect**. Ask the intended conversation to call
`browser_status`; it returns its `clientId`. On the intended page, choose that
connection code under **MCP connection receiving this tab** and click **Share this tab**.
With one connected client, its selection is automatic. Explicit sharing supplies
Chrome's temporary `activeTab` access. Each connection sees only its assigned tabs.

The popup shows the detected connection count and shared-tab count for each
entry. It lists connections across all shared tabs, regardless of the active
tab's owner. One entry does not necessarily mean one chat: compare the complete
`clientId` in both chats. Matching IDs mean shared tab access through one MCP
connection; the extension cannot separate those conversations. A different ID
appears only when another independently connected MCP client exists. A stopped
client must reconnect before it appears. See [connection troubleshooting](docs/multi-session.md#only-one-dropdown-entry).

The agent can then call `browser_list_tabs` and `browser_read_tab` using its new
grant. To hand off a tab, choose a different session and share again: the old
grant and approvals are revoked. **Disconnect selected connection** affects only
that client; **Disconnect** revokes all browser access. No desktop app is needed.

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
at 10,000 characters. One native host serves up to eight MCP clients, with one
active browser request globally and immediate busy errors for competitors.
Cancellation disconnects only its client and revokes that client's grants.
An unresponsive browser exceeding the 65-second host timeout disconnects all
clients. See [cancellation and ownership](docs/multi-session.md). An already approved/started action cannot be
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

## Common questions

### Can Codex CLI control my existing Chrome tabs?

Yes. Install the extension and native host, configure the local MCP server,
then explicitly share a tab. The agent can inspect supported page content and
request clicks or text entry. Individual approval is the default; bounded
approval sessions are available for selected controls and Colab notebooks.

### Do I need the ChatGPT desktop app or a separate API key?

The bridge requires neither. It connects a local MCP client to Chrome through
native messaging. Your coding agent still needs its own account/configuration;
browser results enter that agent's context.

### Can multiple coding-agent sessions use the same browser?

Up to eight independent MCP clients can connect. Choose a connection in the
popup when sharing a tab; that connection alone receives the grant. Chats that
reuse the same MCP connection share its access. After reloading the extension,
ask each chat to call `browser_status`, then share its tabs again.

### How does this compare with Playwright browser automation?

This bridge targets a tab you choose in your existing Chrome profile, using
native messaging and explicit sharing. It does not expose Playwright, Chrome
DevTools Protocol or arbitrary JavaScript evaluation to the agent. The project
uses Playwright separately for disposable-browser tests. File uploads, closed
shadow roots and cross-origin frame control remain unsupported.

## Troubleshooting and removal

- **Native host not found / exited:** verify the extension ID and previewed
  registration paths. Chrome launches
  the host using the Node executable recorded at installation.
- **No tabs in another conversation:** call `browser_status` there, select its
  session code in the popup and share the intended tab with it. Each project must
  configure the MCP server. Existing clients do not share grants automatically.
- **Native host address in use:** only one native host/profile can own
  `~/.local/share/codex-browser-bridge/bridge-v2.sock`. Do not start a second host
  manually. After a crash, inspect the exact socket/process before removing a
  confirmed stale endpoint; the host never replaces another process's socket.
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

Improve multi-session ownership and reconnection feedback based on live use.
The separate WeightForge Rust/CUDA probe can continue when GPU quota permits,
within the explicitly authorized notebook scope.
WeightForge's CUDA probe is separate work; this extension alone does not turn
its Apple Metal backend into a Colab-compatible NVIDIA backend.

## License

[MIT](LICENSE). The extension is an experimental development tool, distributed
as source; no Chrome Web Store or npm package publication is implied.
