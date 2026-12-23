# Browser bridge plan

Started 2026-12-20. The project repository is
https://github.com/shanmeiliu/codex-browser-bridge. Work is independent of
WeightForge and Hiremind; their existing uncommitted changes are preserved.

## Goal

Let a local MCP client such as Codex CLI work with a Chrome tab that the user
has deliberately shared, using the user's existing signed-in browser profile.
The extension does not read Gmail merely because the user uses a Google account.
The first intended follow-up is helping set up an interactive Colab notebook.

## What we learned from Hiremind

Inspected the separate Hiremind Agent project's `frontend-extension/`:
Manifest V3, React/TypeScript/Vite, `activeTab`, `scripting`, storage, explicit
job-site host permissions, injected page UI and an existing local backend.
Its extraction code reads relevant DOM/page text. This establishes that the
user already has an extension workflow; no code or files there were changed.

This extension uses the same MV3/explicit-tab pattern. A small plain JavaScript
popup is sufficient for the connection/approval UI, so React, Vite and a
bundler are unnecessary initially. MCP is the agent interface rather than a
model-provider API: no OpenAI API key, hosted LLM service or server is required.

## Milestone 1: controlled local bridge

- Independent repository and standalone source tree.
- Node 24+, official MCP SDK stdio server and Chrome native messaging host.
- User-owned Unix socket between MCP process and native host; no TCP listener,
  localhost HTTP endpoint, public tunnel or remote browser profile.
- Popup: connect, share current tab, revoke/disconnect, review pending action.
- MCP tools: status, list shared tabs, read shared-document text/control snapshot,
  request click, request fill of an ordinary text field.
- Access bound to Chrome document IDs; navigation/reload/close/disconnect/
  expiry revoke it. Explicit share lasts at most 15 minutes, eight tabs maximum.
- Fresh snapshot IDs/element IDs; no arbitrary JavaScript or model selectors.
- User approves each mutation, with exact replacement text visible for fills.
  One request at a time, approval deadline 60 seconds, bridge timeout 65 seconds.
- Unit tests, real stdio/native-host protocol integration, isolated Chromium
  document smoke test, install preview, setup/acceptance documentation.

The browser consent layer is part of the product, not a promise that the
application can infer every action's consequences. Clicking an approved page
button may submit a form, purchase, delete or trigger arbitrary page behavior.
Always review the actual site and action.

## Milestone 2: install and validate the real user workflow

After reviewing the implementation, the user loads the unpacked extension,
registers the native host for that exact extension ID, adds the MCP command to
Codex, and starts/restarts the CLI session. Verify real toolbar `activeTab`
sharing and native host registration together on a harmless local fixture.
These profile/config changes are not performed by creating the repository.

Then test a chosen signed-in tab without changing account settings: read the
shared page, reject an action, approve a harmless action, revoke access, and
confirm the CLI loses access. Handle authentication manually. No cookie export,
password reading, history enumeration or hidden access to unshared tabs.

## Milestone 3: Colab-specific usability

Inspect Colab's actual DOM and editing controls before promising automation.
Open-root traversal and same-origin frames are now implemented and covered by
local fixtures; the public Colab homepage's open roots are readable. Plan
navigation, cross-origin frame consent, notebook editor text/keyboard
interaction, file upload and long-running runtime status as separate features.
The current prototype does not implement those remaining capabilities. Notebook-cell
execution is a consequential action; keep explicit approval and accurate
operation reporting. Prepare the separate WeightForge CUDA prototype before
claiming a Colab GPU test. The current Metal experiment is not a CUDA build.

## Later, based on real use

- Multi-profile routing and clearer reconnect handling. Multi-session ownership
  is implemented in the [v2 transport](multi-session.md).
- Targeted navigation, keyboard and accessible-tree/screenshot tools.
- Stable extension identity, packaging/update/uninstall experience and optional
  Web Store distribution. No store publication is part of milestone 1.
- Stronger execution receipts, cancellation/timeout UX and careful handling of
  downloads/uploads. No arbitrary evaluate tool as a convenient workaround.
- Scoped session-level action consent only after real workflow feedback; keep
  per-action approval as the initial default.

## Constraints

The implementation supports local macOS/Linux Chrome and Node 24+. Windows,
Firefox, incognito, restricted browser pages, file URLs, cross-origin frames,
canvas-only interfaces and closed shadow roots are not supported. One native
Chrome connection supports up to eight independent MCP clients, with explicit
per-client tab assignment and one active browser request. No background queue or
claim of complete Claude-extension feature parity.

References:
[Chrome activeTab](https://developer.chrome.com/docs/extensions/develop/concepts/activeTab),
[Chrome native messaging](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging),
[official MCP SDK stdio](https://ts.sdk.modelcontextprotocol.io/v2/serving/stdio).
