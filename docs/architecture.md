# Architecture and access boundaries

```mermaid
flowchart LR
  C1[Codex session A] <-->|MCP stdio| M1[Node or Rust MCP client]
  C2[Codex session B] <-->|MCP stdio| M2[Node or Rust MCP client]
  M1 <-->|Private Unix socket| N[Chrome native host and shared broker]
  M2 <-->|Private Unix socket| N
  N <-->|Chrome framed stdio| E[MV3 extension worker]
  U[Popup: assign tab, approve, stop] --> E
  E <-->|Exact document| T[Explicitly shared tab with one owner]
```

## Process ownership

Chrome launches the native host after `connectNative`. Its lifetime belongs to
Chrome, so closing a conversation does not close another client's transport.
The native host owns `~/.local/share/codex-browser-bridge/bridge-v2.sock` (or
the explicitly configured state directory). The parent directory is 0700 and
socket 0600. An existing socket is never replaced automatically.

Each stdio MCP server is an independent client of that broker. A versioned extension
ownership handshake blocks browser requests from mixed old/new components. Tools are
discoverable without a browser connection; `browser_status` connects lazily
and returns a host-assigned `clientId`. Up to eight clients share one native
host. Either Node or Rust can implement either role, using the same versioned
protocol. Rust remains optional and requires no Node at runtime. No daemon,
global configuration, host registration or broad Chrome permission is added.
See [multi-session use and migration](multi-session.md).

Socket permissions isolate other OS users, not hostile programs already running
as the same user. Client IDs are routing identities, not authenticated chat or
human identities. If a client application shares one MCP process among chats,
the bridge cannot distinguish those chats. Chrome native-host registration
restricts which extension origin may launch the host.

## Tab assignment and actions

1. The user opens the extension, connects, selects a connected client code and
   explicitly shares the active tab. Sharing records a random grant ID, owner
   client ID, exact document ID, URL and fifteen-minute expiry. Incognito and
   restricted browser pages are unsupported.
2. `browser_list_tabs` filters by owner. Every read/click/fill/session request
   checks the grant owner against the native-host-assigned client ID. A caller
   cannot choose that identity through tool arguments or wire fields.
3. A read uses an isolated-world helper in that exact document. It traverses
   visible content, open roots and accessible same-origin frames, with bounded
   work/output. Password/hidden/file fields are excluded, but visible content
   may still be sensitive. Page content is always untrusted data.
4. The read creates a snapshot ID and bounded element-ID map. Actions use
   those IDs, not caller-provided selectors or browser JavaScript. DOM objects
   remain in the isolated world. The helper rechecks visibility, fingerprint,
   ownership context, frame/shadow validity and eligibility before dispatch.
5. Individual approval is the default. The popup shows the requesting client,
   target, URL and replacement text. Approval expires after sixty seconds.
   Only extension-popup messages can assign tabs or approve individual actions.
6. The helper consumes the snapshot before mutation. Partial or failed actions
   require inspection; do not retry blindly. Monaco source replacement uses
   the supported editor API with exact model readback and no implicit Run.
   Unsupported/read-only/replaced models fail verification explicitly.
7. Handoff in the popup revokes the old grant, snapshot, approval and continuous
   session before creating a new grant for the selected client. Ownership never
   transfers through an MCP tool. Handoff is refused during dispatched work.

The extension retains `activeTab`, `scripting`, `nativeMessaging` only. No
cookies/history APIs, credential extraction, debugger, arbitrary browser-eval
endpoint, silent cross-tab enumeration or all-sites permission is provided.
There is no HTTP listener or browser-accessible pairing token. Results enter
the MCP client's context and may reach its configured model provider.

## Continuous sessions

Popup-selected sessions enroll up to twenty exact eligible control/method pairs
for ten minutes/fifty actions, within the grant expiry. Unknown/replaced controls
still ask individually. The isolated helper rechecks eligibility at dispatch.

The explicit chat-authorized Colab exception has start/stop MCP tools. It allows
main-document Monaco editing and exact **Run cell** buttons in one already
assigned notebook, with the same time/quota limits. The local client asserts
chat consent; the bridge cannot authenticate chat history. Notebook code is
not semantically sandboxed: it can access runtime files, network and mounted
resources. Neither mode transfers across owners or restored connections.
See [session scope and trust](session-approval.md).

## Capacity and cancellation

Frames are length-prefixed little-endian JSON, at most 256 KiB. Malformed input
closes its connection. The native host generates distinct wire correlation IDs
and overwrites caller identity when forwarding to the extension. Replies route
only to the originating live client. Each client admits one request, and the
broker permits one globally active browser operation; competitors get busy
errors rather than a work queue. Status stays broker-local. Transport buffers
are bounded; see [limits](multi-session.md#transport-and-bounds).

Cancellation, timeout, MCP EOF or process exit drops that client's socket.
An updated client list makes the extension revoke only that owner's grants
and cancel its pending approval. Capacity stays occupied until the browser
acknowledges the request, preventing overlap with uncertain dispatched work.
If no reply arrives within 65 seconds, the native host exits and disconnects
everyone as fail-closed recovery. The client may reconnect with a new ID, but
must receive newly shared grants. No automatic mutation retries occur.

Navigation, reload, tab close and grant expiry revoke the affected grant.
Disconnecting the browser/native port or restarting the worker revokes all
grants. Popup Stop ends continuous approvals, not already-running notebook
code. Cancellation is not rollback: dispatched DOM work may finish after Stop,
and losing the result does not make replay safe.

## Test boundaries

Tests use disposable profiles and local fixtures, never the real signed-in
profile. Full runtime tests exercise actual Node/Rust MCP processes, sockets,
native hosts, extension worker and real Monaco. Playwright adapts Chrome's
native port, and fixture host permissions exist only in temporary extension
copies. The simulated Colab Run handler is not remote GPU execution. The
two-client scenario verifies ownership, handoff, busy behavior, cancellation
isolation and broker survival after the first MCP process exits. Historical
live checks and historical performance data remain separately labelled in
[validation](validation.md) and [runtime comparison](runtime-benchmark.md).
