// Metadata-only check of every exact locked npm version, including transitives.
// No package code or lifecycle scripts execute here. Network access is required.
import { readFile } from "node:fs/promises";

const lock = JSON.parse(
  await readFile(new URL("../package-lock.json", import.meta.url), "utf8"),
);
const packages = [
  ...new Map(
    Object.entries(lock.packages)
      .filter(([path]) => path.startsWith("node_modules/"))
      .map(([path, pkg]) => [
        path.split("node_modules/").at(-1) + "@" + pkg.version,
        { name: path.split("node_modules/").at(-1), ...pkg },
      ]),
  ).values(),
];
const now = Date.now();
const minimum = 14 * 86_400_000;
const failures = [];
let index = 0;
let youngest = { age: Infinity };
await Promise.all(
  Array.from({ length: 4 }, async () => {
    while (index < packages.length) {
      const pkg = packages[index++];
      try {
        const expected = `https://registry.npmjs.org/${pkg.name}/-/`;
        if (
          !pkg.resolved?.startsWith(expected) ||
          !pkg.integrity?.startsWith("sha512-")
        )
          throw new Error(
            "requires official registry tarball and SHA-512 lock integrity",
          );
        const response = await fetch(
          `https://registry.npmjs.org/${encodeURIComponent(pkg.name)}`,
          {
            signal: AbortSignal.timeout(30_000),
          },
        );
        if (!response.ok) throw new Error(`registry HTTP ${response.status}`);
        const metadata = await response.json();
        const published = metadata.time?.[pkg.version];
        const age = now - Date.parse(published);
        if (!Number.isFinite(age) || age < minimum)
          throw new Error(
            `published ${published || "unknown"}; requires 14 full days`,
          );
        if (age < youngest.age)
          youngest = { name: pkg.name, version: pkg.version, published, age };
      } catch (error) {
        failures.push(`${pkg.name}@${pkg.version}: ${error.message}`);
      }
    }
  }),
);
if (failures.length) {
  for (const failure of failures) console.error(failure);
  process.exitCode = 1;
} else {
  console.log(
    `All ${packages.length} locked package versions meet the 14-day minimum.`,
  );
  console.log(
    `Youngest: ${youngest.name}@${youngest.version}, ${Math.floor(youngest.age / 86_400_000)} days; published ${youngest.published}.`,
  );
}
