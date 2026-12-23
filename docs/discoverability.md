# Search visibility and project discovery

## Scope

The public GitHub repository is the install destination. The accompanying blog
article explains the architecture and historical Node/Rust measurements; it is
a separate local draft until its owner publishes it. No Chrome Web Store or npm
listing exists. This is an independent community project, not an official OpenAI
extension.

## Search intent

The README title and opening describe the actual tool: a **Chrome extension and
local MCP server for Codex CLI browser automation**. Related phrases belong in
useful documentation, including Chrome native messaging, selected-tab sharing,
multiple MCP clients and the optional Rust runtime. No search-volume study or
ranking improvement is claimed.

The README answers setup questions directly: existing browser tabs, desktop-app
requirements, multi-client access and the difference from Playwright. Keep those
answers consistent with supported controls and the permission model. Do not
describe this prototype as unrestricted browser control or complete parity with
another product.

## Repository metadata

Description:

> Chrome extension and local MCP server for Codex CLI browser automation, with explicit tab sharing, approval controls, multi-client support and optional Rust runtime.

Topics:

`codex-cli`, `chrome-extension`, `browser-automation`, `mcp`, `mcp-server`,
`model-context-protocol`, `native-messaging`, `rust`, `ai-agents`, `manifest-v3`.

Keep the repository name and existing links stable. A future homepage link
should point to a published install guide or article, not a localhost URL or an
unpublished draft. Repository settings are separate from Git commits.

## Blog boundary

The current blog uses client-side `#post=...` routes and shared page metadata.
Article titles, excerpts and `searchWords` improve its own discovery UI, but
changing those fields does not create per-article HTML descriptions, canonical
links or social cards. The next website milestone is dedicated crawlable article
URLs with rendered article content, unique title/description, canonical URL,
Open Graph metadata and sitemap entries. Establish the public site origin before
setting canonical URLs; retain existing links during a migration.

## Verification and measurement

- Verify the live GitHub description/topics after updating settings.
- Check README links, formatting and accurate setup requirements.
- Keep the blog title and post metadata in sync; preserve unrelated posts.
- After publication, use actual search impressions/clicks and referral traffic
  to assess discovery. GitHub views/clones measure repository traffic, not search
  rankings. No analytics, Search Console registration or sitemap submission is
  performed by this change.
- Indexing and search placement are not guaranteed. Historical bridge benchmark
  results are unrelated to SEO performance.

## Sources

- [GitHub: classify a repository with topics](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/classifying-your-repository-with-topics).
- [Google Search: descriptive titles without keyword stuffing](https://developers.google.com/search/docs/appearance/title-link).
- [Google Search: unique, accurate descriptions and snippets](https://developers.google.com/search/docs/appearance/snippet).
- [Google Search: JavaScript SEO and routing](https://developers.google.com/search/docs/crawling-indexing/javascript/javascript-seo-basics).
