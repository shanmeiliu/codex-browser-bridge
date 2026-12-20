import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
for (const directory of ["src", "scripts", "extension", "test"]) {
  for (const entry of await readdir(directory)) {
    if (!/\.(mjs|js)$/.test(entry)) continue;
    const path = join(directory, entry);
    const result = spawnSync(process.execPath, ["--check", path], {
      stdio: "inherit",
    });
    if (result.status !== 0) process.exit(result.status || 1);
  }
}
const manifest = JSON.parse(await readFile("extension/manifest.json", "utf8"));
if (
  manifest.manifest_version !== 3 ||
  manifest.host_permissions ||
  manifest.externally_connectable ||
  manifest.content_scripts
)
  throw new Error("Unexpected extension access");
console.log("Syntax and extension manifest checks passed.");
