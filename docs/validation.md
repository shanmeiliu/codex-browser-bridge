# Prototype validation

Local checks on 2026-12-20: Apple M3, macOS 26.6.1 arm64, Node 24.14.1,
Chrome for Testing 161.0.8219.4 through Playwright. The official MCP server
and client SDK packages were initially pinned to 2.6.0; exact transitive versions are in
`package-lock.json`. Automated tests use disposable profiles. Separately,
user-approved actions were checked on an explicitly shared Colab notebook;
no Gmail access or notebook code execution was tested.

## Checks

The subsequent [dependency policy](dependency-policy.md) pins SDK 2.4.0 and
Playwright 1.65.2 to meet a fourteen-day waiting period. The
[editor-input tests](editor-input.md) use actual Monaco 0.58.0 and Chromium
159.0.8154.6 with that dependency set. Historical results below retain their
original versions; they are not new performance measurements.

The editor/dependency follow-up passed `npm run check`, all 23 JavaScript tests,
both disposable-browser suites (including real Monaco through Node and Rust),
Rust formatting/Clippy, all seven Rust tests and the Rust release build. The
complete npm lockfile passed the age check and npm audit reported zero known
vulnerabilities. A subsequent live Colab source replacement returned exact
verification for a 37-character harmless cell; a fresh read confirmed the
rendered source. A separate approved Run reconnected to T4 and produced the
expected printed output, confirmed by a fresh read. The later environment-edit
approval timed out without execution. On an approved retry, the full environment
cell was verified and separately run; outputs confirmed a Tesla T4 and CUDA
compiler 13.0.88, with Rust absent. Details are in
[Colab environment](colab-environment.md) and [editor input](editor-input.md).

- `npm run check`: JavaScript syntax and extension manifest boundary checks.
- `npm test`: 22 tests passed, covering framing/parser validation, private Unix socket permissions,
  bounded requests, response correlation, timeout/cancellation, refusal to
  replace active sockets, real SDK tool discovery, legacy MCP stdio discovery,
  native-host framing round trip, actual MCP-client cancellation disconnect, tab grant/action policy, approval/rejection,
  navigation revocation, DOM control filtering, stale-target rejection and
  input events and large Unicode/long-link snapshot byte bounds, setup previews,
  registration replacement refusal and SIGTERM/EOF socket cleanup.
  The additional inspection tests cover nested roots, slotted labels, menu
  roles, hidden/inert/replaced hosts, closed-root exclusion and scan limits.
  Mouse event ordering, partial-dispatch replay prevention and the expanded
  512-root budget also have regression coverage.
- `npm run setup -- --extension-id aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa`: dry-run
  with an explicitly fake ID. Printed expected user-level launcher/manifest
  and MCP command without writing any registration or configuration.
- `npm run test:browser`: real Chromium in a disposable profile. Loads the
  extension, reads an HTTP fixture using document-specific script injection,
  waits for approval before text replacement/click, checks rendered output,
  excludes password and invisible controls, revokes on reload and renders popup.
- `test/runtime-browser.e2e.mjs`: both Node and Rust use their actual MCP
  server/socket/native host with an adapted Chrome native port. Tests cover
  nested roots, slotted controls, menu roles, same-origin frame fill/click,
  frame URL approval context, hidden hosts, navigated-frame rejection and
  cross-origin exclusion. A mouseup-driven menu removes itself after activation;
  both runtimes return partial-dispatch metadata and the observed UI changes.
  All run in disposable profiles.

The public signed-out Colab homepage was also inspected in a disposable
Chromium profile. Its interface uses open shadow roots. The new DOM helper
found 74 open roots, 28 controls (including New notebook and Settings), and
1,703 text characters with no scan limits reached. This external read-only
smoke check used the helper directly; it is not a registered-native-host test
and does not validate notebook editing, runtime allocation or GPU execution.

The automated browser test uses a temporary copy with fixture-only host access
because invoking a real toolbar `activeTab` permission gesture is outside this
headless test. It simulates the native port. Separately, the real Node MCP
server and real native host round-trip through stdio/Unix socket with a
simulated extension. These are meaningful component/integration checks, not a
claim that all real-profile action approvals have been exercised end to end.

After the user installed the real unpacked extension and native host, the actual
Codex MCP tools reported a connected Chrome profile and one explicitly shared
documentation tab. A real `browser_read_tab` succeeded, returning visible text
and controls from that tab. The user also reloaded and reshared after the popup
feedback fix. This verifies the JavaScript read path through the real toolbar
grant and registered native host. No action was requested on that external page;
real-profile approved/rejected mutations on that page were not tested.

Later, real approved Colab actions opened a notebook, connection options and
the Runtime menu, closed the release-notes panel, connected to a GPU runtime
and cancelled the runtime settings dialog. The UI reported a connected T4.
The settings dialog was readable across 160 open roots with no scan limit hit.
Its opening request returned an error despite the dialog appearing; explicit
partial-dispatch metadata was added afterward and validated in disposable
Chromium. A live recheck after reloading confirmed `requiresInspection: true`
with `mousedown`/`mouseup` dispatched, and a fresh read verified the open
dialog across 165 roots without truncation. Approved Cancel and another read
confirmed the dialog closed while the GPU stayed connected. Editor input and
CUDA toolchain inspection were verified afterward as recorded above; WeightForge
GPU inference remains unverified. No model download was performed. See
[page inspection](page-inspection.md) for findings and scope.

The [Rust addition](rust-bridge.md) has separate unit and Node/Rust interop
coverage. Real-profile Rust registration and actions have not been exercised.

Chromium initially could not launch inside the execution sandbox. The same
disposable-profile test was rerun with permission outside it and passed.
Automated browser tests never open the user's regular Chrome profile. Screenshots are generated
under ignored `artifacts/`; the app does not store browsing history/page logs.
A test-orchestration exit-event race in the first MCP test was corrected by
subscribing to child exit before shutting down the client; the final MCP test
passes and exits cleanly.

## Required acceptance before real account use

1. Load the final repository's unpacked `extension/` folder in Chrome, obtain
   its real ID, review the install preview, then register that ID's native host.
2. Add the MCP server to the intended trusted project and restart Codex CLI.
3. Use the local `scripts/fixture.mjs` page first. Confirm CLI tools appear,
   Connect succeeds, the actual toolbar grant permits reading only that tab,
   reject executes nothing, and approved fill/click work.
4. Confirm reload/revoke/disconnect ends access, and an unshared tab cannot be
   read. Check expiry and close/reconnect behavior in the real profile.
5. Only then inspect a chosen signed-in page. Colab notebook editor/frames,
   uploads, keyboard actions, trusted gestures and Google login are not part
   of this implementation's validated functionality.

Native-host registration and project-local MCP configuration were completed
with user authorization. Automated tests use
temporary paths; the Rust addition does not switch the active installation.
