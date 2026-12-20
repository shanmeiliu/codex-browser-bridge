import { mkdir, writeFile, readFile, chmod, access } from "node:fs/promises";
import { constants } from "node:fs";
import { homedir } from "node:os";
import { resolve, join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { HOST_NAME, stateDirectory } from "../src/paths.mjs";

const args = process.argv.slice(2);
const extensionId = args[args.indexOf("--extension-id") + 1];
if (
  !args.includes("--extension-id") ||
  !/^[a-p]{32}$/.test(extensionId || "")
) {
  console.error(
    "Usage: npm run setup -- --extension-id <32-character Chrome ID> [--runtime node|rust] [--install]",
  );
  process.exit(1);
}
if (!["darwin", "linux"].includes(process.platform))
  throw new Error("This prototype supports Chrome on macOS and Linux only");
const project = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const runtime = args.includes("--runtime")
  ? args[args.indexOf("--runtime") + 1]
  : "node";
if (!["node", "rust"].includes(runtime))
  throw new Error("--runtime must be node or rust");
const command =
  runtime === "rust"
    ? join(project, "rust", "target", "release", "codex-browser-bridge-rs")
    : process.execPath;
const hostArgs =
  runtime === "rust"
    ? ["native-host"]
    : [join(project, "src", "native-host.mjs")];
const serverArgs =
  runtime === "rust" ? ["serve"] : [join(project, "src", "server.mjs")];
const state = stateDirectory();
const launcher = join(state, "native-host.sh");
const chromeRoot =
  process.platform === "darwin"
    ? join(homedir(), "Library", "Application Support", "Google", "Chrome")
    : join(
        process.env.XDG_CONFIG_HOME || join(homedir(), ".config"),
        "google-chrome",
      );
const target = join(chromeRoot, "NativeMessagingHosts", `${HOST_NAME}.json`);
const manifest = {
  name: HOST_NAME,
  description: "Codex Browser Bridge local native host",
  path: launcher,
  type: "stdio",
  allowed_origins: [`chrome-extension://${extensionId}/`],
};
const quote = (value) => `'${value.replaceAll("'", "'\\''")}'`;
const script = `#!/bin/sh\nexport BROWSER_BRIDGE_STATE_DIR=${quote(state)}\nexec ${[command, ...hostArgs].map(quote).join(" ")} "$@"\n`;
if (!args.includes("--install")) {
  console.log(
    JSON.stringify(
      {
        mode: "preview-only",
        writes: [launcher, target],
        nativeHostManifest: manifest,
        launcher: script,
        mcp: {
          command,
          args: serverArgs,
        },
        note: "Run again with --install after reviewing these paths. No files or Codex settings were changed.",
      },
      null,
      2,
    ),
  );
} else {
  // Check before creating directories or registration files.
  await access(command, constants.X_OK);
  // Refuse replacing a different host registration or following an existing launcher.
  await mkdir(state, { recursive: true, mode: 0o700 });
  await chmod(state, 0o700);
  await mkdir(dirname(target), { recursive: true });
  const writeOnceOrSame = async (path, content, mode) => {
    try {
      await writeFile(path, content, { flag: "wx", mode });
    } catch (error) {
      if (error.code !== "EEXIST" || (await readFile(path, "utf8")) !== content)
        throw new Error(`Refusing to overwrite existing file: ${path}`);
    }
  };
  await writeOnceOrSame(launcher, script, 0o700);
  await writeOnceOrSame(
    target,
    JSON.stringify(manifest, null, 2) + "\n",
    0o600,
  );
  console.log(
    `Registered Chrome native host: ${target}\nNo Codex configuration was changed. See README for the MCP command.`,
  );
}
