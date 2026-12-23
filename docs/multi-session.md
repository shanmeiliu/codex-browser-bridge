# Multiple MCP sessions

The v2 transport lets up to eight MCP client processes use one extension/native
host. Chrome launches the shared broker when the user clicks **Connect**; each
MCP server is a client of that broker. No conversation owns the shared listener.
MCP tool discovery works even when Chrome is disconnected, and closing the first
MCP process does not terminate the broker or another client's access.

## Use and handoff

1. Update both local components and reload the unpacked extension. Restart the
   configured MCP processes to load the new transport. For Rust, build the release
   executable first. Existing launcher/configuration paths need no changes.
2. Click **Connect** in the extension. Ask each conversation to call
   `browser_status`; it returns `connected` and a random `clientId`.
3. On the tab to share, choose the matching **MCP connection receiving this tab**
   code in the popup and click **Share this tab**. With one client the selection
   is automatic; with several clients a new tab needs an explicit selection.
4. That client can list/read the new grant and request actions. Other clients
   cannot list the tab or use its grant, even if they know its ID.
5. To transfer a tab, select another client and share again. This revokes the
   previous grant, snapshot, pending approval and continuous approval session,
   then creates a fresh grant for the new owner. No approvals transfer. Handoff
   waits until an already-dispatched action finishes.
6. **Disconnect selected connection** closes that MCP connection and revokes its
   grants. **Disconnect** closes the browser/native host connection and revokes
   all grants. **Stop all sessions** stops continuous approval modes; it does not
   disconnect MCP clients or stop code already running in a notebook.

Disconnected clients may reconnect on a later tool request and receive a new
client ID. Reconnection never restores tab access; share again deliberately.
This prevents a restarted conversation inheriting an earlier session's grants.
Browser code cannot invent a client or select its own owner. Local clients also
cannot choose their wire identity; the native host assigns it per socket.

## Only one dropdown entry

The picker lists every currently connected MCP client, not one entry per chat
or shared tab. The popup shows the connection count and each connection's
shared-tab count; option tooltips include its full ID and assigned tab titles.
The active tab's owner does not filter the list.

Ask both chats for `browser_status` and compare their complete `clientId` values:

- Same ID: the host application is sharing one MCP connection. Both chats have
  that connection's tab access; they are not separately isolated by the bridge.
  Adding a second UI entry would falsely imply isolation. Separate clients must
  be launched by the MCP host to obtain distinct connections.
- Different IDs: both should appear while connected. A cancellation, client
  shutdown, targeted disconnect or browser restart can remove an earlier ID.
  Recheck status, then reopen the popup. If both IDs remain connected but one is
  missing, report both status results and the popup's detected count.
- No ID or `connected: false`: finish connection setup first. A response without
  any `clientId` field indicates an older MCP implementation; restart that client
  with current code. Do not silently replace the native host or alter global
  configuration to manufacture another entry.

During the December 22 UI investigation, process/socket inspection found one
MCP server process and one connected client. After the other chat called
`browser_status`, its distinct ID and a second socket were observed; the user's
next screenshot showed both entries. No hidden-connection defect was reproduced,
and switching tabs was not established as the cause of the update. The popup
changes clarify connection setup rather than fix routing. Local regression
tests verify one-to-two-to-one entries, both tab owners, persistent selection and
shared access represented as one connection. Browser fixtures additionally check
the actual popup with two independent Node/Rust MCP clients through each host.

## Transport and bounds

Both Node and Rust implement the same protocol. The native host binds
`~/.local/share/codex-browser-bridge/bridge-v2.sock` (or the configured state
directory). The directory is mode 0700, socket 0600; an existing socket is never
silently replaced. The versioned path avoids sending v2 messages to an old
single-session server. The old `bridge.sock` is not used or deleted by v2.

Each connection receives a version-2 welcome with a generated client ID. A
version-2 ownership handshake from the extension is required before any browser
request is forwarded; mixed old/new components fail closed. The
host notifies the extension of connected IDs. Every forwarded request carries
the host-assigned ID and a new host-generated correlation ID, independent of
caller arguments. The extension stores an owner on each grant and checks that
owner for read, click, fill, notebook-session start and notebook-session stop.
List results are filtered by owner. Popup approvals identify the requesting
session. IDs are routing identities, not authenticated human/chat identities.

- Eight connected clients and eight shared tabs maximum, across all clients.
- One globally active browser request. Competing requests return a busy error;
  they are not queued for future execution. Each client also admits one request.
- Status probes are broker-local and remain available during another client's
  request. They do not read page data or claim that a busy browser is idle.
- Existing 256 KiB frames, 10,000 UTF-16-unit fills, bounded snapshots,
  sixty-second approvals, fifteen-minute grants and ten-minute/fifty-action
  continuous sessions remain in effect.
- The Rust host has bounded transport channels (16 incoming events, two outgoing
  replies per client). These buffer transport events, not browser work. The Node
  host bounds per-socket output buffering; unresponsive clients are disconnected.

## Cancellation and failures

Cancellation, timeout or loss of an MCP process closes only that client's socket.
The host sends an updated client list; the extension revokes that client's tabs
and cancels its pending approval. Other owners retain their grants. Already
dispatched DOM actions may finish; source replacement checks grant validity
again before its main-world editor transaction and before reporting readback.

Global capacity remains occupied until the extension acknowledges the cancelled
request. This prevents an overlapping action after an uncertain partial dispatch.
Another client can briefly receive busy errors during that acknowledgement.
If the extension never responds within 65 seconds, the native host exits and
all clients/grants disconnect. This exceptional fail-closed recovery affects
everyone; normal cancellation does not. Inspect state before retrying a mutation.

Closing Chrome's native port or restarting its worker revokes all clients' grants.
An unclean native-host crash can leave a stale socket: inspect the exact endpoint
and its owner before removing it. No process takeover, automatic stale-socket
deletion, daemon installation or global configuration change is performed.
Only one browser/native host can own the endpoint: simultaneous Chrome profiles
or separate extension installations are not multiplexed by this milestone.

## Scope and trust

A session is an MCP **process/connection**, not a verified Codex conversation.
If a host application shares one MCP connection between conversations, the
bridge cannot distinguish them. If another project does not configure this MCP
server at all, multi-session transport cannot make its tools appear there.

Private socket permissions isolate other OS users, not hostile software running
as the same user. Such software can connect as another local client; tab assignment
remains explicit, but this is not strong authentication against a compromised
local account. The existing chat-authorized notebook mode also trusts the local
client's consent assertion; it does not authenticate chat history or sandbox
notebook code. No Chrome host permission was added.

## Verification

```bash
npm run check
npm test
cargo fmt --manifest-path rust/Cargo.toml --check
cargo clippy --manifest-path rust/Cargo.toml --all-targets --locked -- -D warnings
cargo test --manifest-path rust/Cargo.toml --locked
cargo build --release --manifest-path rust/Cargo.toml --locked
node test/rust-interop.mjs rust/target/release/codex-browser-bridge-rs
env PLAYWRIGHT_BROWSERS_PATH=/path/to/browsers npm run test:browser
env PLAYWRIGHT_BROWSERS_PATH=/path/to/browsers \
  node test/runtime-browser.e2e.mjs rust/target/release/codex-browser-bridge-rs
```

The full browser test uses simultaneous Node and Rust MCP processes through
the same actual native host, repeated with Node and Rust hosts. It checks distinct client IDs, empty foreign
tab lists, denied foreign grants, fresh-grant handoff with approval reset, busy
backpressure, cancellation isolation and continued access after the first client
exits. The Chrome native port is adapted through Playwright; toolbar grants and
Colab are local fixtures in a disposable profile, not signed-in live acceptance.
No GPU/model test or performance improvement is inferred from these checks.

The December 20 latency/RSS tables describe the old topology and dependencies.
The benchmark script now understands v2; even `browser_status` includes a broker
round trip, so new results must be reported separately from the old measurements.
