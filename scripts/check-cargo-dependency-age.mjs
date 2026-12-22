// Metadata only: does not invoke Cargo or execute dependency code.
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const registry = "registry+https://github.com/rust-lang/crates.io-index";
const minimumAge = 14 * 86_400_000;

export function lockedRegistryPackages(text) {
  // Deliberately supports Cargo-generated v4 lockfiles, not arbitrary TOML.
  if (!/^version = 4\s*$/m.test(text))
    throw new Error("requires a Cargo-generated version 4 lockfile");
  const packages = [];
  for (const block of text.split(/^\[\[package\]\]\s*$/m).slice(1)) {
    if (/^\[/m.test(block))
      throw new Error("unsupported lockfile table; review the parser first");
    const fields = {};
    for (const line of block.split("\n")) {
      const match = /^(name|version|source|checksum) = (.+)$/.exec(line);
      if (!match) continue;
      if (Object.hasOwn(fields, match[1]))
        throw new Error(`duplicate ${match[1]}`);
      fields[match[1]] = JSON.parse(match[2]);
    }
    if (
      typeof fields.name !== "string" ||
      !/^[a-zA-Z0-9_-]+$/.test(fields.name) ||
      typeof fields.version !== "string" ||
      !/^\d+\.\d+\.\d+(?:[-+][a-zA-Z0-9.+-]+)?$/.test(fields.version)
    )
      throw new Error("invalid package name or version");
    // Path/workspace packages have no registry publication date.
    if (fields.source === undefined) {
      if (fields.checksum !== undefined)
        throw new Error("checksum without registry source");
      continue;
    }
    if (
      fields.source !== registry ||
      typeof fields.checksum !== "string" ||
      !/^[a-f0-9]{64}$/.test(fields.checksum)
    )
      throw new Error(`${fields.name}: requires crates.io source and SHA-256`);
    packages.push(fields);
  }
  if (!packages.length) throw new Error("no registry packages found");
  return packages;
}

export function checkMetadata(pkg, metadata, now = Date.now()) {
  const version = metadata.version;
  if (
    version?.crate !== pkg.name ||
    version?.num !== pkg.version ||
    version?.checksum !== pkg.checksum
  )
    throw new Error("registry identity or checksum does not match lockfile");
  if (version.yanked !== false)
    throw new Error("yanked or unknown yank status");
  const age = now - Date.parse(version.created_at);
  if (!Number.isFinite(age) || age < minimumAge)
    throw new Error(
      `published ${version.created_at || "unknown"}; requires 14 full days`,
    );
}

async function main(paths) {
  if (!paths.length) paths = [new URL("../rust/Cargo.lock", import.meta.url)];
  const packages = new Map();
  for (const path of paths)
    for (const pkg of lockedRegistryPackages(await readFile(path, "utf8")))
      packages.set(`${pkg.name}@${pkg.version}:${pkg.checksum}`, pkg);
  const pending = [...packages.values()];
  const failures = [];
  const now = Date.now();
  let index = 0;
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      while (index < pending.length) {
        const pkg = pending[index++];
        try {
          const response = await fetch(
            `https://crates.io/api/v1/crates/${encodeURIComponent(pkg.name)}/${encodeURIComponent(pkg.version)}`,
            {
              headers: {
                "User-Agent": "codex-browser-bridge dependency check",
              },
              signal: AbortSignal.timeout(30_000),
            },
          );
          if (!response.ok) throw new Error(`registry HTTP ${response.status}`);
          checkMetadata(pkg, await response.json(), now);
        } catch (error) {
          failures.push(`${pkg.name}@${pkg.version}: ${error.message}`);
        }
      }
    }),
  );
  if (failures.length) throw new Error(failures.join("\n"));
  console.log(
    `All ${pending.length} locked Rust registry versions are non-yanked, match registry checksums and meet the 14-day minimum.`,
  );
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
)
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
