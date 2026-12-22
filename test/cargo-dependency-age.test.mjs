import assert from "node:assert/strict";
import test from "node:test";
import {
  checkMetadata,
  lockedRegistryPackages,
} from "../scripts/check-cargo-dependency-age.mjs";

const checksum = "a".repeat(64);
const lock = `version = 4
[[package]]
name = "local"
version = "0.1.0"
[[package]]
name = "example"
version = "1.2.3"
source = "registry+https://github.com/rust-lang/crates.io-index"
checksum = "${checksum}"
dependencies = [
 "local",
]
`;
const [pkg] = lockedRegistryPackages(lock);
const now = Date.parse("2026-12-21T04:00:00Z");
const metadata = {
  version: {
    crate: "example",
    num: "1.2.3",
    checksum,
    yanked: false,
    created_at: "2026-12-07T04:00:00Z",
  },
};

test("Cargo age parser includes registry packages and excludes local packages", () => {
  assert.equal(lockedRegistryPackages(lock).length, 1);
  assert.equal(pkg.name, "example");
});

test("Cargo age parser rejects unsupported or incomplete lockfiles", () => {
  for (const invalid of [
    lock.replace("version = 4", "version = 3"),
    lock.replace(`checksum = "${checksum}"`, ""),
    lock.replace(
      "registry+https://github.com/rust-lang/crates.io-index",
      "git+https://example.com/repo",
    ),
    lock.replace('name = "example"', 'name = "example"\nname = "duplicate"'),
    'version = 4\n[[package]]\nname = "local"\nversion = "0.1.0"',
  ])
    assert.throws(() => lockedRegistryPackages(invalid));
});

test("Cargo metadata check accepts exactly fourteen full days", () => {
  assert.doesNotThrow(() => checkMetadata(pkg, metadata, now));
});

test("Cargo metadata check fails closed for young, yanked or mismatched versions", () => {
  for (const changes of [
    { created_at: "2026-12-07T04:00:00.001Z" },
    { created_at: "invalid" },
    { yanked: true },
    { yanked: undefined },
    { num: "1.2.4" },
    { crate: "other" },
    { checksum: "b".repeat(64) },
  ])
    assert.throws(() =>
      checkMetadata(pkg, { version: { ...metadata.version, ...changes } }, now),
    );
});
