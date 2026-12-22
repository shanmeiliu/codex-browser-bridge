# Architecture and access boundaries

```mermaid
flowchart LR
  C[Codex CLI / MCP client] <-->|stdio JSON-RPC| M[Node or Rust MCP server]
  M <-->|private Unix socket| N[Chrome native host]
  N <-->|Chrome framed stdio| E[MV3 extension worker]
  U[Popup: share and approve] --> E
  E <-->|document-specific isolated script| T[Explicitly shared tab]
```

Chrome launches the native host after `connectNative`. The MCP server is a
separate process launched by Codex. A socket in
`~/.local/share/codex-browser-bridge/bridge.sock` joins those two local
processes. The parent directory is 0700, socket 0600, and the broker rejects a
second connection. These permissions isolate other OS users, not hostile
programs already running as the same user. Native host registration limits
Chrome access to the extension ID the user installs.

The optional Rust executable has `serve` and `native-host` modes, using the
official `rmcp` SDK for MCP. Either native host interoperates with either server;
only one server may bind a given socket. Its bounded broker uses one semaphore
permit and one connected peer. A dropped request closes the connection as well
as explicit cancellation/timeout. See [Rust bridge](rust-bridge.md) for tests,
setup and platform limits. JavaScript remains responsible for Chrome APIs,
tab grants, DOM snapshots and user approvals.

There is no HTTP listener or CORS policy, no pairing token in page JavaScript,
and no third-party service receiving browser content. Browser results do enter
the MCP client's context, which may be sent to its configured model provider;
this is not a claim that all downstream model processing stays on-device.

## Request lifecycle

1. User connects the extension to the running MCP server and explicitly shares
   a tab in the popup. Access records a random grant ID and exact document ID.
2. `browser_list_tabs` returns shared tab metadata only. It never enumerates
   the user's full tab list. URL query and fragment are omitted from metadata.
3. `browser_read_tab` invokes a fixed isolated-world function. It returns up to
   50,000 characters of page text and 100 eligible controls. Serialized snapshots
   are additionally trimmed to 200,000 UTF-8 JSON bytes. Normal field values
   are not explicitly collected; password/hidden/file controls are excluded.
   Visible page text may still be sensitive; share only the intended tab.
   The reader walks open shadow roots, assigned slots and accessible same-origin
   frames within that shared document. It reports inaccessible frames and scan
   limits, and never obtains additional host permissions. See
   [page inspection](page-inspection.md) for the traversal and lifecycle rules.
4. A read creates a snapshot ID and a bounded map of controls in that isolated
   world. `browser_click`/`browser_fill` accept these IDs, not arbitrary script
   or CSS selectors. The model cannot access the stored DOM node objects.
5. A mutation waits in the worker with a badge indicator. The popup displays
   the operation, target label, tab URL and exact fill text. Only messages from
   the extension's own popup URL can share tabs or approve individual actions.
   A bounded notebook session may instead convey explicit chat authorization
   through the trusted local client, as described below.
6. On approval, the worker rechecks the grant/snapshot and executes in the
   exact document. The page helper rejects disconnected, disabled, sensitive,
   hidden or relabelled controls and changed link destinations. It invalidates
   the snapshot before dispatch, requiring another read even after a partial action.
   Frame document identity and containing shadow roots are also rechecked, so
   replacing/navigating a frame or hiding a containing host invalidates a target.

Labels/DOM content can be misleading and sites can mutate handlers even when
labels do not change. This is stale-target protection, not proof of a website's
intent or transaction safety. Click dispatch sends a fixed synthetic mouse-down,
mouse-up and `.click()` sequence, rechecking target identity between events.
Pages requiring trusted user gestures may refuse it. A completed dispatch is
not proof of application success. No browser-security bypass is attempted.

## Expiry, cancellation and bounds

Detected top-level Monaco input uses a fixed, approval-gated MAIN-world adapter
to call the public editor API and verify full-source model readback. Snapshot
and target validation remain isolated; a random temporary marker binds the
adapter to the approved control. Page code can interfere with MAIN-world APIs,
so this is consistency verification, not a security attestation. No code-run
operation is invoked. See [editor input](editor-input.md) for limits and tests.

- Grants expire after 15 minutes, checked on each operation, and are revoked on
  navigation/reload, tab close, disconnect or explicit user revocation.
- One broker request at a time; additional work receives an immediate busy
  error. The extension also allows only one pending approval. No work queue.
- Approval expires after 60 seconds. The broker times out after 65 seconds;
  cancellation/timeouts close the native connection, clearing browser grants
  and pending approvals. The user reconnects explicitly.
- Approval is not rollback: a browser action already approved/started may
  finish even if its response is lost or the MCP call is cancelled. The client
  must inspect current state before retrying an uncertain mutation.
- Each framed message is limited to 256 KiB. Chrome/native and local socket
  transport use length-prefixed UTF-8 JSON. Stdio MCP output is exclusively the
  SDK protocol; readiness/errors go to stderr.
- The native port keeps the MV3 worker active while connected. No persistent
  tab grant storage, page injection on every website or periodic page polling.
- A clean shutdown removes its owned socket. An existing socket causes a clear
  startup error; the bridge never guesses that another server is stale and
  deletes its endpoint. See README recovery instructions.

## Deliberately omitted capabilities

No cookie/history/bookmark/download permissions, broad host permissions,
`debugger` permission, password extraction, arbitrary JS evaluation, model-controlled
network-request tool, browser account setup, automatic uploads or shell/MCP
configuration edits. Shared top-level pages must be HTTP(S); closed roots and
cross-origin frames are not traversed. Profile registration and the
approved-action workflow still needs real-profile user acceptance testing.

## Selected-control session approvals

The user-authorized [continuous session](session-approval.md) is an opt-in
exception to individual approval. The popup enrolls up to twenty exact control
identities/action pairs for ten minutes or fifty actions within a live tab grant.
The isolated helper rechecks identity and eligibility; snapshots remain one-use.
Only the popup can enable selected-control sessions. Sensitive exclusions, unknown controls and
Monaco editing retain the individual path. No protocol or runtime change is
needed. These controls are not a proof of page-action semantics; the user must
trust the controls they select. Stop/revocation cannot undo a dispatched action.

Chat-authorized notebook sessions are a separate local-MCP exception: the
start/stop tools are forwarded by both runtimes. The worker restricts startup
to a shared Colab notebook and the isolated helper rechecks Monaco/Run cell
eligibility on the exact document. Ten-minute/50-action limits and all lifecycle
revocations apply. The client supplies a consent assertion, not independently
authenticated chat evidence. See [the trust boundary](session-approval.md#chat-authorized-colab-notebook-sessions).
