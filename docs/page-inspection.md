# Page inspection across components and frames

The original reader queried only the top-level document and used body
`innerText`. On the shared Colab homepage it saw the Google header, but none
of the application controls. A signed-out disposable-browser inspection
confirmed that Colab's homepage uses nested open shadow roots. It did not
establish the structure of the user's signed-in notebook editor.

## Supported scope

The fixed injected reader now walks:

- The shared top-level HTTP(S) document.
- Open shadow roots and assigned slot content, including nested components.
- Visible same-origin HTTP(S) iframes and accessible inherited
  `about:blank`/`about:srcdoc` documents, including their open roots.
- Native buttons/links/inputs/textareas and explicit ARIA button, menu-item,
  tab, checkbox/radio, combobox, option, switch and link roles.

Text comes from rendered text nodes, skipping scripts, styles, templates and
input/textarea contents. Password, hidden and file controls remain excluded.
Labels use ARIA labels/references, associated labels, placeholders and bounded
composed text. This gives internal Material controls useful names even when
their labels arrive through slots. CSS-hidden/inert containing hosts are
respected, including across shadow boundaries. A boxless `display: contents`
host is allowed when its descendants are rendered.

No manifest permission changed. Same-origin frame access uses the browser's
ordinary `contentDocument` access checks from the shared document. The reader
does not inject into all frames, request extra host permissions, enumerate
other tabs, open closed roots, or bypass cross-origin/sandbox restrictions.
Closed roots cannot be reliably distinguished from absent roots with this
API; the diagnostic count is specifically a count of open roots traversed.

## Snapshot and action identity

There is one snapshot ID and one global sequence of element IDs across the
inspected page. The injected world's private map retains exact node objects,
owner documents, fingerprints and containing shadow/frame contexts. None of
those DOM objects is sent to the MCP client. Actions still accept only IDs
from the latest snapshot. Individual popup approval is the default; explicitly
selected eligible main-document controls can use a [bounded session](session-approval.md).
Child-frame actions retain individual approval.

Before execution, the helper rechecks the original node, its owner document,
visibility/eligibility/fingerprint, containing root identities and frame
document identities. It also compares frame URLs and `src` attributes against
the captured values. A child-frame reload/navigation, same-document route
change, host replacement, or hidden containing host therefore rejects stale
targets. Source-attribute/document checks reduce navigation races; they do not
prove the page's transaction intent or prevent all handler changes.
The existing conservative tab-update listener can also revoke the entire
tab grant when Chrome reports a subframe route/load as a tab update. Reshare
explicitly in that case; the extension does not silently restore access.

For a frame target, returned element metadata includes a frame ID and redacted
frame URL. The approval popup shows that frame URL. Query/fragment strings are
not exposed in frame metadata; internal identity checks use the original URL.
The existing top-level document ID, grant expiry, one-request limit, cancellation
disconnect and post-mutation snapshot invalidation remain in force.

## Diagnostics and bounds

`browser_read_tab` includes `diagnostics` with `visitedNodes`,
`openShadowRoots`, `frames` and `limitsReached`. Frame records contain a local
ID, a redacted URL and `accessible`/`inaccessible` status. Inaccessible may mean
cross-origin, sandboxed, unsupported document scheme or not yet loaded; it is
not a claim that an extension permission can safely make it readable.

Limits apply to the combined snapshot, not independently to every frame:

| Resource                       |                    Limit |
| ------------------------------ | -----------------------: |
| Visited DOM nodes              |                   20,000 |
| Traversal depth                |                      256 |
| Open shadow roots              |                      512 |
| Frame records                  |                       16 |
| Nested shadow/frame boundaries |                       16 |
| Text characters                |                   50,000 |
| Controls                       |                      100 |
| Serialized snapshot            | 200,000 UTF-8 JSON bytes |
| Native/socket payload          |                  256 KiB |

Reaching a scan limit sets `truncated` and a diagnostic reason. Final byte-size
trimming can also set `truncated`. Control labels have a separate bounded walk
(256 iterations/32 levels/160 output characters). There is no full-page HTML
dump or model-provided script/selector.

## Validation on 2026-12-20

```bash
npm run check
npm test
env PLAYWRIGHT_BROWSERS_PATH=/private/tmp/cbb-browsers npm run test:browser
env PLAYWRIGHT_BROWSERS_PATH=/private/tmp/cbb-browsers \
  node test/runtime-browser.e2e.mjs
```

Use the actual Playwright installation path on another machine. Unit tests
cover nested roots, slots, menu roles, hidden/inert/replaced hosts, closed-root
exclusion, scan limits and existing sensitive-field/byte-bound regressions.
The full runtime test runs both Node and Rust servers/native hosts with real
Chromium DOMs. It checks approval-gated shadow/frame fill and click, frame URL
approval context, stale hidden-host/frame-route/frame-navigation rejection,
cross-origin exclusion and top-level reload revocation. The Chrome native
port remains adapted through Playwright; only the temporary extension copy
has fixture-only localhost host permission.

A separate read-only smoke check used the helper directly on the public,
signed-out Colab homepage in disposable Chromium. It found 74 open roots,
28 controls (including New notebook and Settings), and 1,703 text characters
without reaching scan limits. This was not a real-profile test or a test of
the notebook editor, free GPU allocation or CUDA execution.

## Remaining limitations

Closed roots, cross-origin frames, canvas editors, general contenteditable
input, keyboard events, native select-option changes, uploads and trusted user
gestures are not implemented. A click can reveal another menu, but synthetic
DOM clicks are not guaranteed to drive every custom application.
Supported Monaco controls now use a separate [verified editor adapter](editor-input.md);
this has real-editor fixture coverage and a live approved Colab source-replacement
check with exact model readback. A separately approved Run produced the expected
harmless printed output, confirmed by a fresh read.
Navigation or opening a notebook in another tab requires explicitly sharing
the resulting document. New tabs are never silently granted access.

After source changes, reload the unpacked extension, reconnect and reshare;
the already-running worker does not hot-reload source files. A changed MCP
tool description loads with the next MCP server session, but the existing
read/click/fill wire protocol is compatible with both local runtimes.

## Signed-in Colab findings and follow-up

An explicitly shared notebook was inspected through the real bridge. Reads
found its menus, connection controls and editor textarea. Approved clicks
opened connection options and closed the release-notes side panel. That panel
had exhausted the 100-control and 50,000-character budgets, hiding controls
later in DOM order; those budgets still apply. Closing it exposed the menu.

Clicking the Runtime menu and Change runtime type did not visibly open the
expected UI, despite successful dispatch. The previous implementation called
only `HTMLElement.click()`. The exact Colab event-handler requirement was not
verified; missing mouse events are a compatibility hypothesis, not a proven
site-specific diagnosis.

The click helper now dispatches a fixed synthetic `mousedown`, `mouseup`,
then native-element `.click()` sequence. Each step rechecks the captured
target and containing document/root identities. The snapshot is consumed
before dispatch so a partial action cannot be replayed. A changed target stops
the remaining sequence; effects of already dispatched events cannot be undone.
If the target changes after an event, the result has `completed: false`,
`requiresInspection: true`, `dispatchedEvents` and a reason. This is a partial
outcome, not an instruction to retry. Pre-dispatch stale targets remain errors.
The disposable fixture exercises a shadow-root menu listening to `mouseup`,
including the approval gate, with both Node and Rust bridge runtimes. These
events remain untrusted and do not provide pointer events, keyboard input,
focus/hover simulation, hit testing or genuine browser user activation.
`completed` means dispatch returned, not that the website achieved the intended
result. Read again before deciding what happened; do not retry blindly.

The runtime settings dialog reached the former 128-open-root budget, hiding
accelerator controls. The cap is now 512, while the existing node, depth,
control and serialized-byte limits remain. A regression covers a control
beyond root 128 and truncation at 512. Real Colab dialog coverage after this
change was checked after reloading: the notebook Runtime menu opened through
an approved bridge action, and the runtime dialog was subsequently readable
with 160 open roots and no limits reached. The dialog-opening request returned
an error despite visibly opening the dialog; the new partial-dispatch result
addresses that ambiguous outcome and is tested with a disposable menu that
removes itself on mouseup. A live recheck after reloading also returned
`completed: false`, `requiresInspection: true` and `dispatchedEvents` containing
`mousedown`, `mouseup`. The subsequent read confirmed the runtime dialog was
open, with 165 roots and no scan limits reached. An approved Cancel closed it;
a follow-up read confirmed the dialog was absent and the GPU runtime was
still connected. No settings were saved.

After manual runtime selection and an approved Connect click, a live read
reported `Connected to Python 3 Google Compute Engine backend (GPU)` and
`T4 (Python 3)`. This initially confirmed only the UI connection status.
The subsequent [environment check](colab-environment.md) verified `nvidia-smi`
and CUDA compiler availability; WeightForge CUDA inference remains unverified.
No model was downloaded and no benchmark ran during these checks. Account identifiers,
notebook IDs and shared-tab grants are deliberately omitted here.

### Code-editor support is a separate milestone

The plan below motivated the subsequently added [Monaco adapter](editor-input.md),
tested with the real pinned editor in disposable Chromium. A live Colab check
also verified exact model readback for an approved harmless cell. See that
document for the separate execution status. The original plan follows.

A visible textarea labelled Editor content is not proof that replacing its
value changes the notebook cell model. Current ordinary-field fill must not
be advertised as verified Colab/Monaco editing. Recommended work:

1. Reproduce input with an actual pinned editor in a disposable fixture, rather
   than a textarea simulation. Cover multiline Unicode and replacement, and
   compare the editor's stored document with the approved text.
2. Add a fixed, bounded editor-input operation with exact-text approval,
   document/snapshot identity checks and explicit unsupported-editor errors.
   Never expose arbitrary page scripts or model-supplied editor expressions.
3. Verify the stored source before separately requesting execution. Typing
   code must never implicitly run it; unclear outcomes must stop execution.
4. Validate a harmless cell in an explicitly shared Colab notebook before
   using it for environment checks or benchmarks.

Broader trusted browser input may require a different integration and permission
model. Do not silently add debugger access, broad permissions or account access
to achieve it. Existing CPU/GPU benchmarking work is still pending.

References: [Chrome script injection and permissions](https://developer.chrome.com/docs/extensions/reference/api/scripting),
[open shadow roots](https://developer.mozilla.org/en-US/docs/Web/API/Element/shadowRoot),
[iframe document access](https://developer.mozilla.org/en-US/docs/Web/API/HTMLIFrameElement/contentDocument).
See also [HTMLElement.click](https://developer.mozilla.org/en-US/docs/Web/API/HTMLElement/click)
and [untrusted events](https://developer.mozilla.org/en-US/docs/Web/API/Event/isTrusted).
