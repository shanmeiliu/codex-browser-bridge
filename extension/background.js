import { pageOperation } from "./page.js";
import { replaceMonacoSource } from "./editor.js";
import {
  APPROVAL_MS,
  GRANT_MS,
  publicUrl,
  requireGrant,
  validateAction,
  startSession,
  sessionAllows,
  startNotebookSession,
} from "./policy.js";

const grants = new Map();
let clientIds = [];
let port;
let lastError = "";
let pending;
let executing = false;
const cleanGrants = () => {
  for (const [id, grant] of grants)
    if (grant.expiresAt <= Date.now()) revoke(id);
    else if (
      grant.session?.expiresAt <= Date.now() ||
      grant.session?.remaining <= 0
    )
      endSession(grant);
};
const badge = () => {
  void chrome.action.setBadgeText({
    text: pending
      ? "1"
      : [...grants.values()].some((g) => g.session)
        ? "AUTO"
        : "",
  });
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
function endSession(grant) {
  clearTimeout(grant.session?.timer);
  delete grant.session;
}
function installSession(grant, session) {
  endSession(grant);
  grant.session = session;
  session.timer = setTimeout(
    () => {
      if (grant.session === session) endSession(grant);
      badge();
    },
    Math.max(0, session.expiresAt - Date.now()),
  );
  badge();
}
const sessionInfo = (grant) =>
  grant.session
    ? {
        kind: grant.session.kind || "controls",
        expiresAt: grant.session.expiresAt,
        remaining: grant.session.remaining,
        controls: grant.session.allowed.size,
      }
    : null;
function revoke(id) {
  const grant = grants.get(id);
  if (grant) endSession(grant);
  grants.delete(id);
  if (pending?.params.grantId === id)
    cancelPending("Tab sharing revoked or page navigated");
  badge();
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
async function fillEditor(grant, params, session) {
  const { token } = await run(grant, "prepareEditor", params);
  let outcome;
  let validity;
  try {
    requireGrant(grants, grant.id);
    if (
      session &&
      (grant.session !== session || session.expiresAt <= Date.now())
    )
      throw new Error("Session ended before editor replacement");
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
  if (message.event === "clients") return;
  const { id, method, params = {}, clientId } = message;
  try {
    if (!clientIds.includes(clientId))
      throw new Error(
        "Unknown MCP session; call browser_status and share this tab with that session",
      );
    cleanGrants();
    if (method === "list") {
      respond(
        connection,
        id,
        true,
        [...grants.values()]
          .filter((grant) => grant.clientId === clientId)
          .map((grant) => ({
            grantId: grant.id,
            title: grant.title,
            url: grant.url,
            expiresAt: grant.expiresAt,
            session: sessionInfo(grant),
          })),
      );
      return;
    }
    const grant = requireGrant(grants, params.grantId);
    if (grant.clientId !== clientId)
      throw new Error("Tab is not shared with this MCP session");
    if (method === "stopNotebookSession") {
      endSession(grant);
      badge();
      respond(connection, id, true, { stopped: true });
      return;
    }
    if (executing) throw new Error("Another browser action is executing");
    if (method === "startNotebookSession") {
      if (pending) throw new Error("Finish the pending approval first");
      installSession(grant, startNotebookSession(grant, params.authorization));
      respond(connection, id, true, sessionInfo(grant));
      return;
    }
    if (method === "read") {
      executing = true;
      try {
        const data = await run(grant, "read");
        requireGrant(grants, grant.id);
        if (data.url && data.url !== grant.url) {
          revoke(grant.id);
          throw new Error(
            "Shared page URL changed; share the intended document again",
          );
        }
        grant.snapshot = {
          snapshotId: data.snapshotId,
          elements: data.elements,
        };
        respond(connection, id, true, data);
      } finally {
        executing = false;
      }
      return;
    }
    const element = validateAction(grant, params, method);
    if (pending) throw new Error("Another action is awaiting approval");
    if (sessionAllows(grant, element, method)) {
      const result = await executeAction(grant, method, params, true);
      respond(connection, id, true, result);
      return;
    }
    pending = {
      id,
      port: connection,
      clientId,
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
async function executeAction(grant, method, params, session = false) {
  if (executing) throw new Error("Another browser action is executing");
  const element = validateAction(grant, params, method);
  requireGrant(grants, grant.id);
  if (session) {
    if (!sessionAllows(grant, element, method))
      throw new Error("Session ended");
    grant.session.remaining--;
  }
  executing = true;
  grant.snapshot = undefined;
  try {
    const result =
      method === "fill" && element.editor === "monaco"
        ? await fillEditor(
            grant,
            {
              ...params,
              sessionToken: session ? element.sessionToken : undefined,
              notebookSession: session && grant.session?.kind === "notebook",
              notebookUrl: grant.url,
            },
            session ? grant.session : undefined,
          )
        : await run(grant, method, {
            ...params,
            // Native/MCP callers cannot supply their own session authority.
            sessionToken: session ? element.sessionToken : undefined,
            notebookSession: session && grant.session?.kind === "notebook",
            notebookUrl: grant.url,
          });
    if (result.requiresInspection) endSession(grant);
    return result;
  } catch (error) {
    endSession(grant);
    throw error;
  } finally {
    executing = false;
    cleanGrants();
    badge();
  }
}
function connect() {
  if (port) return;
  lastError = "";
  const connection = chrome.runtime.connectNative("dev.codex.browser_bridge");
  port = connection;
  connection.onMessage.addListener((message) => {
    if (port !== connection) return;
    if (message?.event === "clients") {
      if (
        message.version !== 2 ||
        !Array.isArray(message.clientIds) ||
        message.clientIds.length > 8 ||
        message.clientIds.some(
          (id) => typeof id !== "string" || !/^[a-f0-9-]{36}$/.test(id),
        ) ||
        new Set(message.clientIds).size !== message.clientIds.length
      ) {
        connection.disconnect();
        return;
      }
      clientIds = message.clientIds;
      connection.postMessage({ event: "ready", version: 2 });
      for (const [id, grant] of grants)
        if (!clientIds.includes(grant.clientId)) revoke(id);
      return;
    }
    void request(connection, message);
  });
  connection.onDisconnect.addListener(() => {
    lastError =
      chrome.runtime.lastError?.message ||
      "Disconnected. Ensure the MCP server is running, then reconnect.";
    if (port !== connection) return;
    port = undefined;
    clientIds = [];
    for (const id of grants.keys()) revoke(id);
    cancelPending("Browser bridge disconnected");
    badge();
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
      for (const id of grants.keys()) revoke(id);
      const current = port;
      port = undefined;
      clientIds = [];
      current?.disconnect();
      break;
    }
    case "SHARE_ACTIVE": {
      if (!port) throw new Error("Connect to the local bridge first");
      const clientId =
        message.clientId || (clientIds.length === 1 ? clientIds[0] : undefined);
      if (!clientIds.includes(clientId))
        throw new Error(
          "Select a connected MCP session. Ask the agent to call browser_status first.",
        );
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
      if (!clientIds.includes(clientId))
        throw new Error("MCP session disconnected while sharing");
      if (executing)
        throw new Error(
          "Wait for the current browser action before reassigning a tab",
        );
      for (const [id, grant] of grants) if (grant.tabId === tab.id) revoke(id);
      if (grants.size >= 8) throw new Error("At most eight tabs may be shared");
      const id = crypto.randomUUID();
      grants.set(id, {
        id,
        clientId,
        tabId: tab.id,
        documentId: frame.documentId,
        title: frame.result.title.slice(0, 500),
        url,
        expiresAt: Date.now() + GRANT_MS,
      });
      break;
    }
    case "DISCONNECT_CLIENT": {
      if (!clientIds.includes(message.clientId))
        throw new Error("MCP session is no longer connected");
      for (const [id, grant] of grants)
        if (grant.clientId === message.clientId) revoke(id);
      port?.postMessage({
        event: "disconnectClient",
        clientId: message.clientId,
      });
      break;
    }
    case "REVOKE_ALL":
      for (const id of grants.keys()) revoke(id);
      cancelPending("User revoked tab access");
      break;
    case "REVIEW_SESSION": {
      if (pending || executing)
        throw new Error("Finish the current action first");
      const grant = requireGrant(grants, message.grantId);
      executing = true;
      try {
        const data = await run(grant, "read");
        requireGrant(grants, grant.id);
        grant.snapshot = {
          snapshotId: data.snapshotId,
          elements: data.elements,
        };
      } finally {
        executing = false;
      }
      break;
    }
    case "START_SESSION": {
      if (pending || executing)
        throw new Error("Finish the current action first");
      const grant = requireGrant(grants, message.grantId);
      if (message.snapshotId !== grant.snapshot?.snapshotId)
        throw new Error("Snapshot changed; review controls again");
      const next = startSession(grant, message.choices);
      installSession(grant, next);
      break;
    }
    case "STOP_SESSION":
      for (const grant of grants.values()) endSession(grant);
      badge();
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
        const result = await executeAction(
          grant,
          current.method,
          current.params,
        );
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
  const activeGrant = [...grants.values()].find(
    (g) => g.tabId === activeTab?.id,
  );
  badge();
  return {
    connected: !!port,
    clientIds,
    activeOwner: activeGrant?.clientId,
    activeTabShared: [...grants.values()].some(
      (grant) => grant.tabId === activeTab?.id,
    ),
    lastError,
    activeGrantId: activeGrant?.id,
    session: activeGrant ? sessionInfo(activeGrant) : null,
    review: activeGrant?.snapshot
      ? {
          snapshotId: activeGrant.snapshot.snapshotId,
          controls: activeGrant.snapshot.elements
            .filter((e) => e.sessionMethods?.length)
            .map(({ label, sessionToken, sessionMethods }) => ({
              label,
              token: sessionToken,
              methods: sessionMethods,
            })),
        }
      : null,
    grants: [...grants.values()].map(
      ({ id, title, url, expiresAt, clientId }) => ({
        id,
        title,
        url,
        expiresAt,
        clientId,
      }),
    ),
    pending: pending
      ? {
          id: pending.id,
          clientId: pending.clientId,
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
