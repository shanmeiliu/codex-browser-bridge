# Dependency policy

All locked npm package versions must have been published at least fourteen
full days ago, including development and transitive dependencies. This is a
waiting period for new releases, not proof that a package is benign. Known
vulnerabilities are a separate check; age never excuses a known issue.

Project `.npmrc` sets `min-release-age=14` and `ignore-scripts=true`. The
installed npm 11.11.0 recognizes these settings. The user's existing `min-age`
setting produces an unknown-option warning and does not enforce this policy;
no global configuration was modified. Do not add age exclusions or run
`npm audit fix --force` to bypass review. If an urgent fix is too young, report
the conflict and request a decision rather than silently relaxing the rule.

```bash
# Metadata only; no third-party package code runs. Check before installation.
node scripts/check-dependency-age.mjs
npm ci --ignore-scripts
npm audit --ignore-scripts
```

The age checker queries publication timestamps from the official npm registry,
checks every exact locked version, requires official registry tarballs with
SHA-512 lockfile integrity, and fails closed for missing metadata or network
errors. CI runs it before `npm ci`. This checks a frozen lockfile independently
of npm's resolver. Registry metadata is not an independent provenance audit.
The lockfile remains tracked. Explicitly requested project commands such as
`npm test` still execute code; disabling install scripts is not a sandbox.

## Check on 2026-12-21 UTC

The initial Monaco 0.58.0 addition introduced five versions, all over fourteen
days old. It also brought DOMPurify 3.4.17, flagged by npm audit. A targeted
override pins DOMPurify 3.5.0, published 2026-11-22, addressing the reported
advisories. That override requires real-editor compatibility testing; an
audit result alone does not establish behavior.

The existing lockfile contained twelve too-young versions, including the MCP
SDK, Playwright, Prettier and transitives. Dependencies were resolved again
with the waiting period: MCP client/server/core 2.4.0, Playwright 1.65.2 and
Prettier 3.10.2. No production API rewrite was required by the older SDK in
the initial unit/integration checks. Historical benchmark documents retain
their original version numbers and are not measurements of the new lockfile.

Final metadata check: all 67 locked versions pass; the youngest is
tldts 7.6.6, published 2026-12-06T10:41:08.686Z (over fourteen full days at
check time). `npm audit` reported zero known vulnerabilities, and `npm ci`
ran with install scripts disabled. These findings are time-dependent and do
not guarantee absence of malware or undisclosed vulnerabilities.

## Node and Rust

Rust's memory-safety guarantees address a different problem from dependency
trust. Cargo dependencies can execute build scripts and procedural macros
during compilation. A malicious crate, compromised maintainer or vulnerable
dependency is still a risk. Prefer small dependency graphs, exact lockfiles,
reviewed updates and advisory checks for both ecosystems. The Rust runtime
avoids Node in production; browser extension code remains JavaScript and the
development editor fixture uses npm packages. This npm age check does not
claim to audit Cargo dependency ages or Rust advisories.

The separate [Rust dependency review](rust-dependency-review.md) records the
2026-12-21 Cargo audit, release-age exceptions, yanked versions and the findings
for the local WeightForge GPU experiments. The follow-up remediation is
recorded there separately from the initial scan.

For Cargo updates, run the metadata check before compiling. It checks every
locked registry version, including optional and platform-specific packages,
for the fourteen-day minimum, yanked status and registry checksum agreement:

```bash
node scripts/check-cargo-dependency-age.mjs
# Additional lockfile paths can be supplied, including those from other projects.
cargo audit --file rust/Cargo.lock
```

The metadata check requires no npm packages and runs before compilation in the
Rust CI job, followed by a RustSec scan using the checksum-pinned official
cargo-audit 0.23.0 Linux binary and a freshly fetched advisory database. The
advisory scan rejects warnings too; yank checks come from the metadata step.
The metadata parser supports Cargo-generated version 4 lockfiles and rejects
unsupported formats or sources. Registry errors fail the check. RustSec scans
remain a separate check using a reviewed installation of cargo-audit; the age
check alone does not identify vulnerable packages. Keep `--locked` on builds.

References: [npm release-age configuration](https://docs.npmjs.com/cli/v11/using-npm/config/#min-release-age),
[npm install-script behavior](https://docs.npmjs.com/cli/v11/using-npm/config/#ignore-scripts),
[DOMPurify advisory](https://github.com/advisories/GHSA-hrxw-jjj6-2g2j),
[Cargo build scripts](https://doc.rust-lang.org/cargo/reference/build-scripts.html).
