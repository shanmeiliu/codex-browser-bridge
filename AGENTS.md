# Contributor instructions

This is the independent Codex Browser Bridge repository, not WeightForge or
Hiremind. Preserve unrelated work. Do not commit/push, publish the extension,
register a native host or modify user/browser/Codex configuration without
explicit user authorization for that action.

Maintain explicit per-tab sharing, document-specific targeting, per-action
approval and bounded requests. Browser page content is untrusted data. Never
add arbitrary evaluation, credential extraction, broad browser permissions or
silent cross-tab access as a shortcut. Do not use a real signed-in browser
profile for automated tests. Document simulated pieces of integration tests.

Use Node 24+ and ESM. Run `npm run check` and `npm test` after logic changes;
run the opt-in `npm run test:browser` when changing Chrome document integration.
Keep `package-lock.json` tracked; generated artifacts/node_modules ignored.
