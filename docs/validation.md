# Prototype validation

Local checks on 2026-12-20: Apple M3, macOS 26.6.1 arm64, Node 24.14.1,
Chrome for Testing 161.0.8219.4 through Playwright. The official MCP server
and client SDK packages are pinned to 2.6.0; exact transitive versions are in
`package-lock.json`. No live Google account, Gmail or Colab was used.

## Checks

- `npm run check`: JavaScript syntax and extension manifest boundary checks.
- `npm test`: 14 tests passed, covering framing/parser validation, private Unix socket permissions,
  bounded requests, response correlation, timeout/cancellation, refusal to
  replace active sockets, real SDK tool discovery, legacy MCP stdio discovery,
  native-host framing round trip, actual MCP-client cancellation disconnect, tab grant/action policy, approval/rejection,
  navigation revocation, DOM control filtering, stale-target rejection and
  input events and large Unicode/long-link snapshot byte bounds.
- `npm run setup -- --extension-id aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa`: dry-run
  with an explicitly fake ID. Printed expected user-level launcher/manifest
  and MCP command without writing any registration or configuration.
- `npm run test:browser`: real Chromium in a disposable profile. Loads the
  extension, reads an HTTP fixture using document-specific script injection,
  waits for approval before text replacement/click, checks rendered output,
  excludes password and invisible controls, revokes on reload and renders popup.

The automated browser test uses a temporary copy with fixture-only host access
because invoking a real toolbar `activeTab` permission gesture is outside this
headless test. It simulates the native port. Separately, the real Node MCP
server and real native host round-trip through stdio/Unix socket with a
simulated extension. These are meaningful component/integration checks, not a
claim that user-profile native-host registration plus real toolbar permission
has already been exercised end to end.

Chromium initially could not launch inside the execution sandbox. The same
disposable-profile test was rerun with permission outside it and passed.
The user's regular Chrome profile was never opened. Screenshots are generated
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

No commits/pushes or user/browser/Codex configuration edits are part of these
checks. GitHub repository creation was explicitly requested; its private
remote is separate from the uncommitted local implementation.
