const byId = (id) => document.getElementById(id);
let pendingId;
let busy = 0;
let sequence = 0;
let renderedSequence = 0;
let sessionReview;
let activeGrantId;
let reviewSnapshot;
let reviewLoading = false;
let reviewMessage = "";
let reviewFailed = false;
let lastState;
const selected = new Map();
function renderReviewFeedback() {
  byId("review-session").disabled =
    reviewLoading || !activeGrantId || !!lastState?.pending;
  byId("review-session").textContent = reviewLoading
    ? "Reading controls…"
    : sessionReview
      ? "Review controls again"
      : "Review this tab’s controls";
  byId("review-session").setAttribute("aria-busy", String(reviewLoading));
  byId("session-feedback").textContent = reviewMessage;
  byId("session-feedback").hidden = !reviewMessage;
  byId("session-feedback").classList.toggle("review-error", reviewFailed);
}
function render(state) {
  lastState = state;
  activeGrantId = state.activeGrantId;
  const clients = state.clientIds || [];
  const choices = clients.map((id) => {
    const tabs = state.grants.filter((grant) => grant.clientId === id);
    const count = `${tabs.length} shared tab${tabs.length === 1 ? "" : "s"}`;
    return {
      id,
      label: `Connection ${id.slice(0, 8)} · ${count}`,
      title: [id, ...tabs.map((grant) => grant.title)].join("\n"),
    };
  });
  const picker = byId("client");
  const prior = picker.value;
  if (
    JSON.stringify(
      [...picker.options].map((o) => ({
        id: o.value,
        label: o.textContent,
        title: o.title,
      })),
    ) !== JSON.stringify(choices)
  ) {
    picker.replaceChildren(
      ...choices.map(({ id, label, title }) => {
        const option = document.createElement("option");
        option.value = id;
        option.textContent = label;
        option.title = title;
        return option;
      }),
    );
    if (clients.includes(prior)) picker.value = prior;
    else if (clients.includes(state.activeOwner))
      picker.value = state.activeOwner;
    else if (clients.length > 1) picker.selectedIndex = -1;
  }
  byId("client-count").textContent =
    `${clients.length} MCP connection${clients.length === 1 ? "" : "s"} detected.`;
  byId("client-status").textContent = !clients.length
    ? ""
    : state.activeOwner
      ? `Owner: ${state.activeOwner.slice(0, 8)}. Sharing again transfers this tab.`
      : "Choose your chat’s connection code, then share.";
  byId("disconnect-client").disabled = !picker.value;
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
    url.textContent = `${grant.url}${grant.clientId ? ` · Session ${grant.clientId.slice(0, 8)}` : ""}`;
    item.append(url);
    list.append(item);
  }
  if (!state.grants.length) {
    const item = document.createElement("li");
    item.textContent = "No tabs shared";
    list.append(item);
  }
  if (!activeGrantId && state.activeTabShared) {
    reviewMessage =
      "Reload the extension to update its background worker, then reconnect and share this tab again.";
    reviewFailed = true;
  }
  renderReviewFeedback();
  byId("stop-session").disabled = !state.connected;
  byId("session-status").textContent = state.session
    ? `${state.session.kind === "notebook" ? "Chat-authorized notebook editing and execution" : "Session active"} · ${Math.max(0, Math.ceil((state.session.expiresAt - Date.now()) / 1000))} seconds · ${state.session.remaining} actions left${state.session.kind === "notebook" ? "" : ` · ${state.session.controls} approved controls`}`
    : "Ask every time";
  byId("session-status").classList.toggle("session-active", !!state.session);
  const review = sessionReview && state.review?.snapshotId === sessionReview;
  // Keep an explicit result if another page read invalidates the review.
  byId("session-review").hidden = !sessionReview;
  if (sessionReview && !review) {
    selected.clear();
    byId("session-controls").textContent = "Controls need a fresh review.";
    byId("start-session").disabled = true;
    reviewMessage =
      "The page snapshot changed. Review controls again before starting a session.";
    reviewFailed = true;
    renderReviewFeedback();
  }
  if (review && reviewSnapshot !== sessionReview) {
    reviewSnapshot = sessionReview;
    selected.clear();
    const controls = byId("session-controls");
    controls.replaceChildren();
    for (const control of state.review.controls) {
      for (const method of control.methods) {
        const row = document.createElement("label");
        const input = document.createElement("input");
        input.type = "checkbox";
        const key = `${control.token}:${method}`;
        input.addEventListener("change", () => {
          if (input.checked)
            selected.set(key, { token: control.token, method });
          else selected.delete(key);
          byId("start-session").disabled = !selected.size || selected.size > 20;
        });
        row.append(
          input,
          document.createTextNode(
            `${method === "fill" ? "Type in" : "Click"} “${control.label}”`,
          ),
        );
        controls.append(row);
      }
    }
    if (!state.review.controls.length)
      controls.textContent =
        "No eligible controls. Actions on this page will ask individually.";
    byId("start-session").disabled = true;
    byId("start-session").hidden = !state.review.controls.length;
  }
  const pending = state.pending;
  pendingId = pending?.id;
  byId("approval").hidden = !pending;
  if (pending) {
    byId("action").textContent =
      `${pending.clientId ? `Session ${pending.clientId.slice(0, 8)}: ` : ""}${pending.method === "fill" ? (pending.editor ? "Replace entire editor source in" : "Replace text in") : "Click"} “${pending.label}”`;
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
  // Polling must never swallow a user's Stop (or another explicit UI action).
  if (busy && type === "STATE") return;
  busy++;
  const requestSequence = ++sequence;
  if (type === "REVIEW_SESSION") {
    reviewLoading = true;
    reviewFailed = false;
    reviewMessage = "Reading the shared tab’s controls…";
    renderReviewFeedback();
  }
  try {
    const response = await chrome.runtime.sendMessage({ type, ...extra });
    if (requestSequence < renderedSequence) return;
    renderedSequence = requestSequence;
    if (!response?.ok)
      throw new Error(response?.error || "Extension worker unavailable");
    if (type !== "STATE") showError();
    if (type === "REVIEW_SESSION") {
      if (!response.result.review?.snapshotId)
        throw new Error(
          "The background worker returned no review. Reload the extension, reconnect and share the tab again.",
        );
      sessionReview = response.result.review?.snapshotId;
      reviewSnapshot = undefined;
      const count = response.result.review.controls.length;
      reviewMessage = count
        ? `${count} eligible controls found. Select the controls below that you trust.`
        : "No eligible controls on this page. Open the page or menu you want to control, then review again. Individual approval is still available.";
      reviewFailed = false;
    }
    if (
      [
        "START_SESSION",
        "STOP_SESSION",
        "DISCONNECT",
        "REVOKE_ALL",
        "SHARE_ACTIVE",
      ].includes(type)
    ) {
      sessionReview = undefined;
      reviewMessage = "";
      reviewFailed = false;
    }
    render(response.result);
    if (type === "REVIEW_SESSION")
      byId("session-feedback").scrollIntoView?.({ block: "nearest" });
  } catch (error) {
    if (requestSequence >= renderedSequence) {
      showError(error.message);
      if (["REVIEW_SESSION", "START_SESSION"].includes(type)) {
        reviewMessage = error.message;
        reviewFailed = true;
        renderReviewFeedback();
        byId("session-feedback").scrollIntoView?.({ block: "nearest" });
      }
    }
  } finally {
    if (type === "REVIEW_SESSION") {
      reviewLoading = false;
      renderReviewFeedback();
    }
    busy--;
  }
}
for (const [id, type] of [
  ["connect", "CONNECT"],
  ["disconnect", "DISCONNECT"],
  ["revoke", "REVOKE_ALL"],
])
  byId(id).addEventListener("click", () => {
    void send(type);
  });
byId("share").addEventListener(
  "click",
  () => void send("SHARE_ACTIVE", { clientId: byId("client").value }),
);
byId("client").addEventListener("change", () => {
  byId("disconnect-client").disabled = !byId("client").value;
});
byId("disconnect-client").addEventListener(
  "click",
  () => void send("DISCONNECT_CLIENT", { clientId: byId("client").value }),
);
byId("approve").addEventListener("click", () => {
  void send("APPROVE", { id: pendingId });
});
byId("reject").addEventListener("click", () => {
  void send("REJECT", { id: pendingId });
});
byId("review-session").addEventListener("click", () => {
  void send("REVIEW_SESSION", { grantId: activeGrantId });
});
byId("start-session").addEventListener("click", () => {
  void send("START_SESSION", {
    grantId: activeGrantId,
    snapshotId: sessionReview,
    choices: [...selected.values()],
  });
});
byId("stop-session").addEventListener("click", () => {
  void send("STOP_SESSION");
});
void send("STATE");
setInterval(() => {
  void send("STATE");
}, 1000);
