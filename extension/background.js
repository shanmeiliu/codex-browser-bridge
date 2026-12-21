import { pageOperation } from "./page.js";
import { replaceMonacoSource } from "./editor.js";
import {
  APPROVAL_MS,
  GRANT_MS,
  publicUrl,
  requireGrant,
  validateAction,
} from "./policy.js";

const grants = new Map();
let port;
let lastError = "";
let pending;
const cleanGrants = () => {
  for (const [id, grant] of grants)
    if (grant.expiresAt <= Date.now()) revoke(id);
};
const badge = () => {
  void chrome.action.setBadgeText({ text: pending ? "1" : "" });
};
const respond = (connection, id, ok, data) => {
  try {
    connection.postMessage({
      id,
      ok,
      ...(ok ? { result: data } : { error: String(data).slice(0, 500) }),
    });
  } catch {
    /* disconnected */
  }
};
function cancelPending(reason) {
  if (!pending) return;
  const current = pending;
  pending = undefined;
  clearTimeout(current.timer);
  respond(current.port, current.id, false, reason);
  badge();
}
function revoke(id) {
  grants.delete(id);
  if (pending?.params.grantId === id)
    cancelPending("Tab sharing revoked or page navigated");
}
async function run(grant, method, params = {}) {
  // Document-specific targeting prevents races with navigation/reloads.
  const result = await chrome.scripting.executeScript({
    target: { tabId: grant.tabId, documentIds: [grant.documentId] },
    world: "ISOLATED",
    func: pageOperation,
    args: [method, params],
  });
  if (
    result.length !== 1 ||
    result[0].documentId !== grant.documentId ||
    result[0].error ||
    !result[0].result
  )
    throw new Error(
      result[0]?.error?.message || "Shared document is no longer available",
    );
  return result[0].result;
}
async function fillEditor(grant, params) {
  const { token } = await run(grant, "prepareEditor", params);
  let outcome;
  let validity;
  try {
    requireGrant(grants, grant.id);
    const results = await chrome.scripting.executeScript({
      target: { tabId: grant.tabId, documentIds: [grant.documentId] },
      world: "MAIN",
      func: replaceMonacoSource,
      args: [token, params.text],
    });
    outcome =
      results.length === 1 && results[0].documentId === grant.documentId
        ? results[0].result
        : undefined;
  } finally {
    validity = await run(grant, "finishEditor", { token });
  }
  requireGrant(grants, grant.id);
  // Do not expose other model contents. Source is used only for exact readback.
  const verified =
    validity.valid &&
    outcome?.verified === true &&
    outcome.storedSource === params.text;
  return {
    completed: verified,
    operation: "fill",
    editor: "monaco",
    verified,
    requiresInspection: !verified,
    characters: params.text.length,
    reason: verified
      ? "Approved source matches the page editor model; bridge did not request execution"
      : String(
          outcome?.reason ||
            "Editor verification failed; inspect before another action",
        ).slice(0, 300),
  };
}
async function request(connection, message) {
  if (
    connection !== port ||
    !message ||
    typeof message.id !== "string" ||
    message.id.length > 100
  )
    return;
  const { id, method, params = {} } = message;
  try {
    cleanGrants();
    if (method === "list") {
      respond(
        connection,
        id,
        true,
        [...grants.values()].map(({ id: grantId, title, url, expiresAt }) => ({
          grantId,
          title,
          url,
          expiresAt,
        })),
      );
      return;
    }
    const grant = requireGrant(grants, params.grantId);
    if (method === "read") {
      const data = await run(grant, "read");
      requireGrant(grants, grant.id);
      grant.snapshot = { snapshotId: data.snapshotId, elements: data.elements };
      respond(connection, id, true, data);
      return;
    }
    const element = validateAction(grant, params, method);
    if (pending) throw new Error("Another action is awaiting approval");
    pending = {
      id,
      port: connection,
      method,
      params,
      label: element.label,
      editor: element.editor,
      url: element.frameUrl || grant.url,
      expiresAt: Date.now() + APPROVAL_MS,
    };
    pending.timer = setTimeout(
      () => cancelPending("Approval timed out; no action executed"),
      APPROVAL_MS,
    );
    badge();
  } catch (error) {
    respond(connection, id, false, error.message);
  }
}
function connect() {
  if (port) return;
  lastError = "";
  const connection = chrome.runtime.connectNative("dev.codex.browser_bridge");
  port = connection;
  connection.onMessage.addListener((message) => {
    void request(connection, message);
  });
  connection.onDisconnect.addListener(() => {
    lastError =
      chrome.runtime.lastError?.message ||
      "Disconnected. Ensure the MCP server is running, then reconnect.";
    if (port !== connection) return;
    port = undefined;
    grants.clear();
    cancelPending("Browser bridge disconnected");
  });
}
async function ui(message) {
  cleanGrants();
  switch (message.type) {
    case "CONNECT":
      connect();
      break;
    case "DISCONNECT": {
      cancelPending("User disconnected");
      grants.clear();
      const current = port;
      port = undefined;
      current?.disconnect();
      break;
    }
    case "SHARE_ACTIVE": {
      if (!port) throw new Error("Connect to the local bridge first");
      const [tab] = await chrome.tabs.query({
        active: true,
        lastFocusedWindow: true,
      });
      if (!tab?.id || tab.incognito)
        throw new Error("Select an ordinary non-incognito tab");
      const url = publicUrl(tab.url);
      const [frame] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        world: "ISOLATED",
        func: () => ({ url: location.href, title: document.title }),
      });
      if (!frame?.documentId || publicUrl(frame.result.url) !== url)
        throw new Error("Page changed while sharing; try again");
      for (const [id, grant] of grants) if (grant.tabId === tab.id) revoke(id);
      if (grants.size >= 8) throw new Error("At most eight tabs may be shared");
      const id = crypto.randomUUID();
      grants.set(id, {
        id,
        tabId: tab.id,
        documentId: frame.documentId,
        title: frame.result.title.slice(0, 500),
        url,
        expiresAt: Date.now() + GRANT_MS,
      });
      break;
    }
    case "REVOKE_ALL":
      grants.clear();
      cancelPending("User revoked tab access");
      break;
    case "REJECT":
      if (message.id === pending?.id) cancelPending("User rejected the action");
      break;
    case "APPROVE": {
      if (
        !pending ||
        message.id !== pending.id ||
        pending.expiresAt <= Date.now()
      )
        throw new Error("Approval expired");
      const current = pending;
      pending = undefined;
      clearTimeout(current.timer);
      badge();
      try {
        const grant = requireGrant(grants, current.params.grantId);
        const element = validateAction(grant, current.params, current.method);
        const result =
          current.method === "fill" && element.editor === "monaco"
            ? await fillEditor(grant, current.params)
            : await run(grant, current.method, current.params);
        grant.snapshot = undefined;
        respond(current.port, current.id, true, result);
      } catch (error) {
        respond(current.port, current.id, false, error.message);
        throw error;
      }
      break;
    }
    case "STATE":
      break;
    default:
      throw new Error("Unknown popup action");
  }
  const [activeTab] = await chrome.tabs.query({
    active: true,
    lastFocusedWindow: true,
  });
  return {
    connected: !!port,
    activeTabShared: [...grants.values()].some(
      (grant) => grant.tabId === activeTab?.id,
    ),
    lastError,
    grants: [...grants.values()].map(({ id, title, url, expiresAt }) => ({
      id,
      title,
      url,
      expiresAt,
    })),
    pending: pending
      ? {
          id: pending.id,
          method: pending.method,
          editor: pending.editor,
          label: pending.label,
          url: pending.url,
          expiresAt: pending.expiresAt,
          ...(pending.method === "fill" ? { text: pending.params.text } : {}),
        }
      : null,
  };
}
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  // Only our popup can grant access/approve actions, never a webpage.
  if (
    sender.id !== chrome.runtime.id ||
    sender.url !== chrome.runtime.getURL("popup.html")
  )
    return false;
  ui(message).then(
    (result) => sendResponse({ ok: true, result }),
    (error) => sendResponse({ ok: false, error: error.message }),
  );
  return true;
});
chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (change.status === "loading" || change.url)
    for (const [id, grant] of grants) if (grant.tabId === tabId) revoke(id);
});
chrome.tabs.onRemoved.addListener((tabId) => {
  for (const [id, grant] of grants) if (grant.tabId === tabId) revoke(id);
});
chrome.action.setBadgeBackgroundColor({ color: "#b45309" });
