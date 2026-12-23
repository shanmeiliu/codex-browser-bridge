import { homedir } from "node:os";
import { join } from "node:path";
export const HOST_NAME = "dev.codex.browser_bridge";
export const stateDirectory = () =>
  process.env.BROWSER_BRIDGE_STATE_DIR ||
  join(homedir(), ".local", "share", "codex-browser-bridge");
export const socketPath = () => join(stateDirectory(), "bridge-v2.sock");
