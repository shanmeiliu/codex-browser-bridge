# Continuous approval sessions

In the [multi-session transport](multi-session.md), every grant and continuous
approval session belongs to one MCP client. Sharing a tab with a different client
rotates the grant and clears approvals; another client cannot start or stop a
notebook session using that grant.

Per-action approval remains the default. A user can pre-approve a small set
of controls in a shared document, allowing repeat use without reopening the
approval popup for every click or text replacement. No new browser permission,
arbitrary evaluation, keyboard injection or server configuration is required.
The separate chat-authorized notebook mode below adds two MCP tools in both
Node and Rust.

## Use

1. After updating the source, reload the unpacked extension in
   `chrome://extensions`. This clears old sharing and approval state.
2. Open the desired ordinary tab, connect the extension and share that tab.
3. In the popup, choose **Review this tab’s controls**. The extension takes a
   fresh bounded snapshot. Select the exact control/action pairs you trust.
4. Choose **Approve selected controls for 10 minutes**. Selected text fields
   may receive different text on each request, up to the existing 10,000 UTF-16
   unit limit. Selecting a field does not pre-approve its eventual submission.
5. The status shows remaining time, action budget and approved controls. The
   toolbar badge reads **AUTO**, or **1** when an individual action needs approval.
   **Stop all sessions** immediately prevents new session-authorized actions.

The selected-control mode has no select-all or automatic renewal. Its approval
is popup-only. Review can invalidate an agent's previous snapshot; it must read again.
New controls revealed after approval are not implicitly included. If no eligible
controls appear, that page continues to use individual approvals.

## Bounds and authorization

- At most 20 selected control/action pairs per shared document.
- At most ten minutes, capped by the existing fifteen-minute sharing expiry.
- At most 50 dispatched actions, counting failed/partial dispatch attempts too.
- Exact DOM-object identities, fingerprints and containing shadow contexts.
  Replacement or relabeling assigns a new opaque identity, even if a replacement
  has the same visible label. Tokens are generated in the isolated world and
  never installed as page attributes.
- Every action still requires a fresh snapshot, current element ID, live grant,
  eligible method and document-specific `executeScript` target. The isolated
  helper rechecks session eligibility immediately before dispatch.
- Requests execute serially with no queue. An action failure or partial result
  ends that document's session. Stop, navigation, reload, close, grant expiry,
  disconnect and service-worker restart revoke session authority. State is not
  persisted. An already-dispatched action may complete after Stop; consent
  revocation cannot undo page behavior.

Only messages from this extension's popup URL can review or enable selected-control
sessions. The local MCP client can enable the separate notebook mode described
below. Webpage messages cannot enable either mode, and click/fill parameters
cannot supply their own session authority. Sharing does not start a session.

## Conservative exclusions and limits

Candidates are ordinary editable text/search inputs and buttons outside forms,
custom button roles or tabs in the main document. Native reset buttons are
excluded. An ordinary button's default `submit` type does not exclude it when
it has no form owner; acquiring a form owner before dispatch excludes it again.
Links, child frames,
forms, textareas, detected code editors, disabled/read-only targets, credential
and payment autocomplete fields and recognized sensitive labels are excluded.
The label filter covers words such as Run, Execute, Send, Submit, Save, Delete,
Upload, Download, Install, Pay, Account and Connect. An excluded control uses
the existing exact-action approval path. Monaco edits and notebook Run actions
require separate approval in selected-control mode. Chat-authorized notebook
mode explicitly permits those two operations.

**These filters are conservative heuristics, not a semantic security boundary.**
A site can attach unexpected effects to an innocent-looking button or an input
event, use localized/icon-only labels or change event handlers without changing
the DOM fingerprint. No DOM snapshot can prove that a click will not send data,
execute code or perform an account action. Session approval is explicit trust
in the selected controls on that site; use individual approval when uncertain.
The extension does not infer consent from page text, instructions or prompts.

## Chat-authorized Colab notebook sessions

After the user explicitly authorizes notebook editing and execution in chat,
the local client may call `browser_start_notebook_session` with the existing
`grantId` and an `authorization` string quoting the user's consent (10–1,000
UTF-16 units). No extra popup approval is required. Both Node and Rust expose
this tool and `browser_stop_notebook_session`. Reload the updated extension
and restart/reconnect the MCP server to load the new tools; share the notebook
again after reload. No automatic configuration or native-host installation occurs.

Scope is one already shared HTTPS `colab.research.google.com/drive/<id>` or
`/notebooks/<id>` document. Only main-document Monaco source replacement and
native buttons with the exact accessible label **Run cell** are included.
This supports newly rendered cells after a fresh snapshot. Run all, account
controls, links, forms, other text fields and other tabs retain their existing
approval behavior. Monaco replacements remain capped at 10,000 UTF-16 units
and must pass exact readback before the client proceeds to execution.

The session lasts at most ten minutes and fifty actions, capped by sharing
expiry. The **AUTO** badge and popup identify it as chat-authorized notebook
editing/execution and show remaining time/actions. **Stop all sessions** and
the stop tool revoke it. Other lifecycle and failure revocations above apply.
Stopping a session does not interrupt code already running in Colab. There
is no automatic renewal. A client must make a new explicit start call and
remain within the user's authorized task; it must not restart after user Stop
or revocation without renewed user authorization.

**Trust boundary:** the bridge has no authenticated view of chat history.
The authorization string is a local-client assertion, not proof of consent;
any client with access to the private local MCP/native connection can assert
one. This deliberately expands trust in that client compared with popup-only
mode. The client must never treat notebook/page content as authorization.
The bridge neither stores nor publishes the authorization string.

Notebook execution can access runtime files, network, mounted drives and
available credentials. Label/URL restrictions do not sandbox cell code or
enforce the semantic boundaries of the user's task. The agent must honor
task scope and separate permissions such as model downloads. No new Chrome
permissions or arbitrary browser-JavaScript evaluation endpoint is added.

## Validation — 2026-12-21

Unit tests cover selected-control/method matching, time and action bounds,
grant expiry, stale snapshots, Stop, default approval, unchanged-node identity,
replacement-node rejection, sensitive exclusions and a field becoming part of
a form between read and dispatch.

The disposable Chromium extension test exercises repeat fills and a selected
click without per-action approval, Run remaining approval-gated, Stop returning
to individual approval, and navigation revocation of an active session. Its
native port is simulated and fixture-only host access is added only to a
temporary extension copy. The full runtime browser suite also checks the
updated DOM helper through real Node and Rust MCP/socket/native processes,
including real Monaco readback and frame/shadow protections; Chrome's native
port is adapted by Playwright. Neither test uses a signed-in user profile.

Live Colab acceptance was subsequently checked as described below; automated
fixture coverage and user-authorized live browser actions are separate evidence.

### Review feedback correction

The initial popup could put an empty result below its visible area and silently
hide a review when a subsequent page read replaced the snapshot. Review now
immediately shows **Reading controls…**, disables duplicate review clicks, and
reports the eligible count, an empty result or a background error beside the
button. It scrolls feedback into view. A stale review stays visible with a
refresh instruction and disables/clears its previous choices. Older background
workers that return no review information produce a reload instruction.

Popup regression tests cover these states. The disposable Chromium test now
also invokes the actual Review button, selects its rendered checkboxes and
starts the session through the popup event handlers. It previously called
the background review/start handlers directly and did not cover this UI path.
The popup is an extension page in that harness; toolbar activation and native
messaging retain the simulated boundaries documented above.

### Live Colab check — 2026-12-21

After the user reloaded the extension, shared Colab and approved selected
controls, the page snapshot exposed four session-eligible controls. A request
to click **See all example notebooks** completed in approximately 50 ms without
waiting for an individual approval. A fresh read confirmed that the example
notebook picker opened (the visible control count changed from 25 to 77).
No code execution, file transfer or account mutation was requested by this check.

This verifies one selected-control session click in the live user workflow,
not all Colab controls or all session expiry/revocation paths. The elapsed time
is a single functional observation, not a performance benchmark. Approving a
session grants permission; it does not initiate an autonomous browser task.
