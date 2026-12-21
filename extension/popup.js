const byId = (id) => document.getElementById(id);
let pendingId;
let busy = false;
function render(state) {
  byId("status").textContent = state.connected
    ? "Connected to your local bridge"
    : "Not connected";
  byId("connect").disabled = state.connected;
  byId("disconnect").disabled = !state.connected;
  byId("share").disabled = !state.connected;
  byId("share").textContent = state.activeTabShared
    ? "✓ This tab is shared"
    : "Share this tab";
  byId("share").classList.toggle("shared", state.activeTabShared);
  byId("sharing-status").textContent = state.activeTabShared
    ? "Your agent can read this tab. Use Stop sharing all to revoke access."
    : "This tab is not shared.";
  const list = byId("grants");
  list.replaceChildren();
  for (const grant of state.grants) {
    const item = document.createElement("li");
    item.textContent = grant.title;
    const url = document.createElement("small");
    url.textContent = grant.url;
    item.append(url);
    list.append(item);
  }
  if (!state.grants.length) {
    const item = document.createElement("li");
    item.textContent = "No tabs shared";
    list.append(item);
  }
  const pending = state.pending;
  pendingId = pending?.id;
  byId("approval").hidden = !pending;
  if (pending) {
    byId("action").textContent =
      `${pending.method === "fill" ? (pending.editor ? "Replace entire editor source in" : "Replace text in") : "Click"} “${pending.label}”`;
    byId("destination").textContent = pending.url;
    byId("value").hidden = pending.method !== "fill";
    byId("value").value = pending.text || "";
    byId("expires").textContent =
      `Expires in ${Math.max(0, Math.ceil((pending.expiresAt - Date.now()) / 1000))} seconds`;
  }
  if (state.lastError) showError(state.lastError);
}
function showError(message = "") {
  byId("error").hidden = !message;
  byId("error").textContent = message;
}
async function send(type, extra = {}) {
  if (busy) return;
  busy = true;
  try {
    const response = await chrome.runtime.sendMessage({ type, ...extra });
    if (!response?.ok)
      throw new Error(response?.error || "Extension worker unavailable");
    if (type !== "STATE") showError();
    render(response.result);
  } catch (error) {
    showError(error.message);
  } finally {
    busy = false;
  }
}
for (const [id, type] of [
  ["connect", "CONNECT"],
  ["disconnect", "DISCONNECT"],
  ["share", "SHARE_ACTIVE"],
  ["revoke", "REVOKE_ALL"],
])
  byId(id).addEventListener("click", () => {
    void send(type);
  });
byId("approve").addEventListener("click", () => {
  void send("APPROVE", { id: pendingId });
});
byId("reject").addEventListener("click", () => {
  void send("REJECT", { id: pendingId });
});
void send("STATE");
setInterval(() => {
  void send("STATE");
}, 1000);
