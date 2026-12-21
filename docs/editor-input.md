# Verified Monaco source replacement

`browser_fill` detects Monaco's `textarea.inputarea` and newer
`.native-edit-context` controls inside `.monaco-editor`. The snapshot marks
them `editor: "monaco"`. Ordinary-field value assignment is refused for these
controls. The popup labels the operation **Replace entire editor source** and
shows the exact proposed text. No automatic Run operation is included.

Support is deliberately narrow: top-level-document Monaco editors with the
public `window.monaco.editor.getEditors()` API, at most 256 registered editors,
and an existing source and replacement of at most 10,000 UTF-16 code units.
Empty source is supported. Inputs use LF newlines; CR input is rejected rather
than silently transformed. Other editor families, closed roots, cross-origin
documents and frame editors are unsupported. Merely recognizing the DOM does
not guarantee that its public API is available. The explicitly shared Colab
notebook used in the live acceptance check did expose it (see below).

## Targeting and verification

1. After explicit approval, the isolated-world helper rechecks the snapshot,
   exact node, fingerprint and containing roots. It consumes the snapshot and
   temporarily marks only that node with a random transaction token.
2. A fixed MAIN-world function receives only that token and the approved text.
   Its bounded DOM walk finds exactly one marked control. It selects exactly
   one editor whose DOM contains the control, checks the model and read-only
   options, and replaces the model's full range through `executeEdits`.
3. The function reads the same model back, using LF, and checks for a swapped
   model, disposal, detached target or oversized result. The worker independently
   compares the returned source to the approved text and requires a successful
   isolated-world target recheck. Returned source is discarded, not sent to MCP.
4. Cleanup removes the marker even if the public API is unavailable or throws.
   Navigation can prevent cleanup on the old document; no action transfers to
   the new one. Normal grant expiry, approval timeout and document targeting apply.

Successful results include `verified: true`, `editor: "monaco"` and character
count. Unsupported/mismatched results have `verified: false`,
`requiresInspection: true` and a reason. An edit may already have happened
before verification fails; there is no automatic rollback or retry. A fresh
read is required for another action. Do not execute code following failure.

## Trust and permissions

The adapter is repository-owned code with fixed API calls. It does not accept
client scripts, expressions, selectors, model identifiers, URLs or keyboard
commands. No permission, native registration or user configuration was added.
It uses the existing document-specific scripting permission.

MAIN shares the page's JavaScript context. Page code can replace Monaco APIs,
observe the transaction/text, fabricate readback and react to source edits.
This is consistency verification on a cooperative site, not an attestation
against a malicious page. The bridge never requests evaluation or execution of
the supplied source, but page-defined change handlers can run. A separate Run
click still needs separate approval; the site can change source later.

## Live Colab acceptance

On 2026-12-21 UTC, after reloading the unpacked extension and explicitly
resharing the notebook, an approved source replacement set the cell to
`print("Browser Bridge editor check")` plus a trailing LF. The real bridge
returned `verified: true`, `completed: true`, `requiresInspection: false`
and 37 UTF-16 code units. A fresh read showed that source rendered in the
cell. This verifies source replacement and model readback on that Colab
document through the installed Node bridge; other deployments may differ.

The runtime had disconnected due to inactivity. A separate approved Run cell
click initiated reconnection to the selected T4 runtime. A subsequent read
confirmed execution count 1, a successful cell indicator, and the exact output
`Browser Bridge editor check`. This verifies the edit/readback/separate-run/
output-read flow on that notebook. The installed bridge runtime was Node;
Rust's browser coverage remains through the disposable integration fixtures.
GPU visibility through `nvidia-smi`, CUDA compiler availability and WeightForge
GPU inference are separate checks. The environment-inspection edit approval
timed out; no environment code was inserted or executed, and a fresh read
confirmed the previous harmless output remained. A later approved retry inserted
and verified the 616-character environment-check source; a separate approved Run
completed successfully. Results are in [Colab environment](colab-environment.md).

## Reproducible validation

```bash
node scripts/check-dependency-age.mjs
npm ci --ignore-scripts
npm run check
npm test
cargo build --release --manifest-path rust/Cargo.toml --locked
node test/runtime-browser.e2e.mjs
```

The fixture serves actual pinned Monaco 0.58.0 locally, not a simulated
textarea/model. Tests exercise both actual Node and Rust MCP servers/native
hosts, with Chrome's native port adapted through Playwright and fixture-only
host permission in a temporary extension copy. The browser profile is
disposable. Tests cover approval before mutation, full-source replacement,
multiline Unicode, empty replacement, exact stored model readback, preserving
a second editor, absent public API, read-only state, model swapping and marker
cleanup. No supplied code is run. Unit tests also ensure ordinary fill refuses
Monaco and transaction tokens cannot be reused.

The checked dependency set follows the [14-day policy](dependency-policy.md).
Its DOMPurify override addresses the npm advisories without selecting a
too-young release. The tests must pass with that override and the older SDK.
The matching test browser is Chromium 159.0.8154.6 through Playwright 1.65.2;
older reports used a different locked dependency set.

References: [Monaco getEditors](https://microsoft.github.io/monaco-editor/typedoc/functions/editor_editor_api.editor.getEditors.html),
[editor API](https://microsoft.github.io/monaco-editor/typedoc/interfaces/editor_editor_api.editor.ICodeEditor.html),
[Chrome execution worlds](https://developer.chrome.com/docs/extensions/reference/api/scripting#type-ExecutionWorld).
