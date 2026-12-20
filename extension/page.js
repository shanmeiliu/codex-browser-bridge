// Self-contained: Chrome serializes this function into its ISOLATED world.
// No page scripts, arbitrary JS, selectors or credentials arrive from the model.
export function pageOperation(operation, params = {}) {
  const key = "__codexBrowserBridge_v1";
  const safeTypes = ["text", "search", "email", "url", "tel", "number"];
  const visible = (node) => {
    if (
      !node.isConnected ||
      !node.getClientRects().length ||
      node.closest("[inert]")
    )
      return false;
    if (
      typeof node.checkVisibility === "function" &&
      !node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
    )
      return false;
    const style = getComputedStyle(node);
    return (
      !["hidden", "collapse"].includes(style.visibility) &&
      style.opacity !== "0"
    );
  };
  const fillable = (node) =>
    (node instanceof HTMLTextAreaElement ||
      (node instanceof HTMLInputElement && safeTypes.includes(node.type))) &&
    !node.disabled &&
    !node.readOnly;
  const label = (node) =>
    (
      node.getAttribute("aria-label") ||
      node.labels?.[0]?.innerText ||
      node.getAttribute("placeholder") ||
      node.innerText ||
      node.getAttribute("title") ||
      node.tagName
    )
      .trim()
      .slice(0, 160);
  const fingerprint = (node) =>
    JSON.stringify([
      node.tagName,
      node.getAttribute("type"),
      node.getAttribute("href"),
      node.getAttribute("role"),
      label(node),
    ]);
  const allowed = (node) => {
    if (
      !visible(node) ||
      node.matches(":disabled") ||
      node.disabled ||
      node.getAttribute("aria-disabled") === "true"
    )
      return false;
    if (
      node instanceof HTMLInputElement &&
      ![
        ...safeTypes,
        "button",
        "submit",
        "reset",
        "checkbox",
        "radio",
      ].includes(node.type)
    )
      return false;
    if (node instanceof HTMLAnchorElement) {
      if (node.hasAttribute("download")) return false;
      try {
        if (!["http:", "https:"].includes(new URL(node.href).protocol))
          return false;
      } catch {
        return false;
      }
    }
    return true;
  };
  if (operation === "read") {
    const elements = [];
    const nodes = new Map();
    for (const node of document.querySelectorAll(
      'button,a[href],input,textarea,[role="button"]',
    )) {
      if (!allowed(node)) continue;
      const id = `e${elements.length + 1}`;
      nodes.set(id, { node, fingerprint: fingerprint(node) });
      elements.push({
        id,
        tag: node.tagName.toLowerCase(),
        label: label(node),
        fillable: fillable(node),
        ...(node instanceof HTMLAnchorElement
          ? {
              destination: (
                new URL(node.href).origin + new URL(node.href).pathname
              ).slice(0, 2048),
            }
          : {}),
      });
      if (elements.length >= 100) break;
    }
    const snapshotId = crypto.randomUUID();
    globalThis[key] = { snapshotId, nodes };
    const text = document.body?.innerText || "";
    const data = {
      snapshotId,
      title: document.title.slice(0, 500),
      url: (location.origin + location.pathname).slice(0, 4096),
      text: text.slice(0, 50_000),
      truncated: text.length > 50_000,
      elements,
    };
    // Character limits alone do not bound UTF-8/escaped JSON byte size.
    // Leave room for native-message IDs/envelopes below the 256 KiB frame cap.
    while (new TextEncoder().encode(JSON.stringify(data)).length > 200_000) {
      data.truncated = true;
      if (data.text.length)
        data.text = data.text.slice(0, Math.floor(data.text.length * 0.75));
      else data.elements.pop();
    }
    return data;
  }
  const state = globalThis[key];
  if (!state || state.snapshotId !== params.snapshotId)
    throw new Error("Stale snapshot; read again");
  const target = state.nodes.get(params.elementId);
  if (
    !target ||
    !allowed(target.node) ||
    fingerprint(target.node) !== target.fingerprint
  )
    throw new Error("Target changed; read again");
  const node = target.node;
  if (operation === "fill") {
    if (
      !fillable(node) ||
      typeof params.text !== "string" ||
      params.text.length > 10_000
    )
      throw new Error("Field is not an ordinary editable text field");
    const proto =
      node instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value").set.call(node, params.text);
    node.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    node.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
  } else if (operation === "click") {
    node.click();
  } else throw new Error("Unsupported page operation");
  // Never reuse a snapshot after any mutation, including a non-navigating click.
  delete globalThis[key];
  return { completed: true, operation };
}
