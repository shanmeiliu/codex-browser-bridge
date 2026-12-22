// Self-contained: Chrome serializes this function into its ISOLATED world.
// Inputs are fixed operations and snapshot IDs, never model-provided scripts.
export function pageOperation(operation, params = {}) {
  const key = "__codexBrowserBridge_v1";
  const safeTypes = ["text", "search", "email", "url", "tel", "number"];
  const controls =
    'button,a[href],input,textarea,.monaco-editor .native-edit-context,[role="button"],[role="menuitem"],[role="menuitemcheckbox"],[role="menuitemradio"],[role="tab"],[role="checkbox"],[role="radio"],[role="combobox"],[role="option"],[role="switch"],[role="link"]';
  const parent = (node) =>
    node.assignedSlot || node.parentElement || node.getRootNode()?.host;
  const styleBlocks = (node) => {
    const style = node.ownerDocument.defaultView.getComputedStyle(node);
    return (
      node.hasAttribute("inert") ||
      style.display === "none" ||
      ["hidden", "collapse"].includes(style.visibility) ||
      style.opacity === "0" ||
      style.contentVisibility === "hidden"
    );
  };
  const ancestorsVisible = (node) => {
    if (!node.isConnected) return false;
    let ancestor = node;
    for (let depth = 0; ancestor; depth++, ancestor = parent(ancestor)) {
      if (depth >= 256 || styleBlocks(ancestor)) return false;
    }
    return true;
  };
  const visible = (node) =>
    !!node.getClientRects().length &&
    (typeof node.checkVisibility !== "function" ||
      node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) &&
    ancestorsVisible(node);
  const realm = (node) => node.ownerDocument.defaultView;
  const isInput = (node) => node instanceof realm(node).HTMLInputElement;
  const isAnchor = (node) => node instanceof realm(node).HTMLAnchorElement;
  const isMonaco = (node) =>
    node.matches("textarea.inputarea,.native-edit-context") &&
    !!node.closest(".monaco-editor");
  const fillable = (node) =>
    (isMonaco(node) ||
      node instanceof realm(node).HTMLTextAreaElement ||
      (isInput(node) && safeTypes.includes(node.type))) &&
    !node.disabled &&
    !node.readOnly;
  const children = (node) => {
    if (node.nodeType === 1 && node.localName === "slot") {
      const assigned = node.assignedNodes({ flatten: true });
      if (assigned.length) return assigned;
    }
    return node.shadowRoot?.childNodes || node.childNodes;
  };
  // Small composed-text fallback for slotted Material buttons. Never use an
  // entire shadow root's stylesheet text as a control label.
  const labelText = (node) => {
    const parts = [];
    const stack = [children(node)[Symbol.iterator]()];
    let visited = 0,
      length = 0;
    while (stack.length && visited++ < 256 && length < 160) {
      const next = stack.at(-1).next();
      if (next.done) {
        stack.pop();
        continue;
      }
      const child = next.value;
      if (child.nodeType === 3) {
        const text = child.nodeValue.trim();
        if (text) {
          parts.push(text);
          length += text.length;
        }
      } else if (
        child.nodeType === 1 &&
        !child.matches("script,style,noscript,template,input,textarea") &&
        !styleBlocks(child)
      ) {
        if (stack.length < 32) stack.push(children(child)[Symbol.iterator]());
      }
    }
    return parts.join(" ").slice(0, 160);
  };
  const label = (node) => {
    const labelledBy = (node.getAttribute("aria-labelledby") || "")
      .split(/\s+/)
      .slice(0, 8)
      .map((id) => id && node.getRootNode().getElementById?.(id))
      .filter(Boolean)
      .map(labelText)
      .join(" ");
    return (
      node.getAttribute("aria-label") ||
      labelledBy ||
      (node.labels?.[0] && labelText(node.labels[0])) ||
      node.getAttribute("placeholder") ||
      labelText(node) ||
      node.getAttribute("title") ||
      node.tagName
    )
      .trim()
      .slice(0, 160);
  };
  const fingerprint = (node) =>
    JSON.stringify([
      node.tagName,
      node.getAttribute("type"),
      node.getAttribute("href"),
      node.getAttribute("role"),
      label(node),
      node.getAttribute("autocomplete"),
      node.getAttribute("formaction"),
      node.getAttribute("onclick"),
    ]);
  // Tokens stay in this isolated document, bound to the same DOM object and
  // fingerprint. Replaced/relabelled controls never inherit session approval.
  const sessionNodes =
    globalThis[`${key}_sessionNodes`] ||
    (globalThis[`${key}_sessionNodes`] = new WeakMap());
  const sessionMethods = (node, contexts) => {
    if (
      node.ownerDocument !== document ||
      contexts.some((context) => context.kind === "frame") ||
      isMonaco(node) ||
      isAnchor(node) ||
      node.form ||
      node.closest("form,.CodeMirror,.cm-editor,[role=code]") ||
      /password|one-time-code|cc-|username/i.test(
        node.getAttribute("autocomplete") || "",
      ) ||
      /\b(run|execute|play|send|submit|save|publish|commit|delete|remove|upload|download|install|purchase|pay|buy|subscribe|checkout|sign|login|logout|account|password|secret|token|credential|authorize|permission|connect|share|confirm)\b/i.test(
        label(node),
      )
    )
      return [];
    // Exact user-selected controls only, not a claim to infer page semantics.
    if (
      isInput(node) &&
      ["text", "search"].includes(node.type) &&
      fillable(node)
    )
      return ["fill"];
    if (
      (node.localName === "button" && node.type !== "reset") ||
      (!["button", "input"].includes(node.localName) &&
        node.getAttribute("role") === "button") ||
      node.getAttribute("role") === "tab"
    )
      return ["click"];
    return [];
  };
  const notebookMethods = (node, contexts) => {
    if (
      location.origin !== "https://colab.research.google.com" ||
      (params.notebookSession &&
        location.origin + location.pathname !== params.notebookUrl) ||
      !/^\/(drive|notebooks)\/[A-Za-z0-9_-]+$/.test(location.pathname) ||
      node.ownerDocument !== document ||
      contexts.some((context) => context.kind === "frame") ||
      node.form ||
      node.closest("form")
    )
      return [];
    if (isMonaco(node) && fillable(node)) return ["fill"];
    if (node.localName === "button" && label(node) === "Run cell")
      return ["click"];
    return [];
  };
  const allowed = (node) => {
    if (
      !visible(node) ||
      node.matches(":disabled") ||
      node.disabled ||
      node.getAttribute("aria-disabled") === "true"
    )
      return false;
    if (
      isInput(node) &&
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
    if (isAnchor(node)) {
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
  const frameUrl = (doc) => {
    if (["about:blank", "about:srcdoc"].includes(doc.URL)) return doc.URL;
    const url = new URL(doc.URL);
    return (url.origin + url.pathname).slice(0, 2048);
  };
  const contextValid = (contexts) =>
    contexts.every((context) => {
      if (
        !(context.kind === "frame"
          ? visible(context.element)
          : ancestorsVisible(context.element))
      )
        return false;
      try {
        return context.kind === "frame"
          ? context.element.contentDocument === context.document &&
              context.document.URL === context.url &&
              context.element.getAttribute("src") === context.source
          : context.element.shadowRoot === context.root;
      } catch {
        return false;
      }
    });
  if (operation === "read") {
    const elements = [],
      parts = [],
      nodes = new Map();
    const diagnostics = {
      visitedNodes: 0,
      openShadowRoots: 0,
      frames: [],
      limitsReached: [],
    };
    const limit = (name) => {
      if (!diagnostics.limitsReached.includes(name))
        diagnostics.limitsReached.push(name);
    };
    const stack = [
      {
        iterator: [document.body || document.documentElement][
          Symbol.iterator
        ](),
        contexts: [],
        frame: null,
      },
    ];
    let textLength = 0;
    while (stack.length && diagnostics.visitedNodes < 20_000) {
      const current = stack.at(-1),
        next = current.iterator.next();
      if (next.done) {
        stack.pop();
        continue;
      }
      const node = next.value;
      if (!node) continue;
      diagnostics.visitedNodes++;
      if (node.nodeType === 3) {
        const text = node.nodeValue.trim();
        if (
          text &&
          textLength < 50_000 &&
          node.parentElement &&
          visible(node.parentElement)
        ) {
          parts.push(text.slice(0, 50_000 - textLength));
          textLength += parts.at(-1).length + 1;
        } else if (text && textLength >= 50_000) limit("text");
        continue;
      }
      if (
        node.nodeType !== 1 ||
        node.matches("script,style,noscript,template") ||
        styleBlocks(node)
      )
        continue;
      if (node.matches(controls) && allowed(node)) {
        if (elements.length < 100) {
          const id = `e${elements.length + 1}`;
          const methods = sessionMethods(node, current.contexts);
          const notebook = notebookMethods(node, current.contexts);
          let identity = sessionNodes.get(node);
          if (
            !identity ||
            identity.fingerprint !== fingerprint(node) ||
            identity.contexts.length !== current.contexts.length ||
            identity.contexts.some(
              (context, index) =>
                context.element !== current.contexts[index].element ||
                context.root !== current.contexts[index].root,
            )
          ) {
            identity = {
              token: crypto.randomUUID(),
              fingerprint: fingerprint(node),
              contexts: current.contexts,
            };
            sessionNodes.set(node, identity);
          }
          nodes.set(id, {
            node,
            document: node.ownerDocument,
            contexts: current.contexts,
            fingerprint: fingerprint(node),
            sessionToken: identity.token,
          });
          elements.push({
            id,
            tag: node.localName,
            label: label(node),
            ...(methods.length || notebook.length
              ? {
                  sessionToken: identity.token,
                  sessionMethods: methods,
                  notebookMethods: notebook,
                }
              : {}),
            fillable:
              fillable(node) &&
              (!isMonaco(node) || node.ownerDocument === document),
            ...(isMonaco(node) ? { editor: "monaco" } : {}),
            ...(node.getAttribute("role")
              ? { role: node.getAttribute("role").slice(0, 40) }
              : {}),
            ...(current.frame
              ? { frameId: current.frame.id, frameUrl: current.frame.url }
              : {}),
            ...(isAnchor(node)
              ? {
                  destination: (
                    new URL(node.href).origin + new URL(node.href).pathname
                  ).slice(0, 2048),
                }
              : {}),
          });
        } else limit("controls");
      }
      if (stack.length >= 256) {
        limit("depth");
        continue;
      }
      if (node.localName === "iframe") {
        if (!visible(node)) continue;
        if (diagnostics.frames.length >= 16) {
          limit("frames");
          continue;
        }
        const frame = {
          id: `f${diagnostics.frames.length + 1}`,
          url: "",
          status: "inaccessible",
        };
        diagnostics.frames.push(frame);
        try {
          // Reading contentDocument respects the same-origin/sandbox boundary.
          const doc = node.contentDocument;
          if (
            doc &&
            (["about:blank", "about:srcdoc"].includes(doc.URL) ||
              (["https:", "http:"].includes(new URL(doc.URL).protocol) &&
                new URL(doc.URL).origin === location.origin))
          ) {
            frame.url = frameUrl(doc);
            frame.status = "accessible";
            if (current.contexts.length >= 16) {
              limit("boundaries");
              continue;
            }
            stack.push({
              iterator: [doc.body || doc.documentElement][Symbol.iterator](),
              contexts: [
                ...current.contexts,
                {
                  kind: "frame",
                  element: node,
                  document: doc,
                  url: doc.URL,
                  source: node.getAttribute("src"),
                },
              ],
              frame,
            });
          } else {
            frame.url = new URL(
              node.src || "about:blank",
              node.ownerDocument.URL,
            ).origin;
          }
        } catch {
          /* Report inaccessible frames, never bypass origin isolation. */
        }
        continue;
      }
      if (node.matches("input,textarea")) continue; // Do not collect field values as text.
      let contexts = current.contexts;
      if (node.shadowRoot) {
        if (diagnostics.openShadowRoots >= 512 || contexts.length >= 16) {
          limit("boundaries");
          continue;
        }
        diagnostics.openShadowRoots++;
        contexts = [
          ...contexts,
          { kind: "shadow", element: node, root: node.shadowRoot },
        ];
      }
      stack.push({
        iterator: children(node)[Symbol.iterator](),
        contexts,
        frame: current.frame,
      });
    }
    if (stack.length) limit("nodes");
    const snapshotId = crypto.randomUUID();
    globalThis[key] = { snapshotId, nodes };
    const data = {
      snapshotId,
      title: document.title.slice(0, 500),
      url: (location.origin + location.pathname).slice(0, 4096),
      text: parts.join("\n").slice(0, 50_000),
      truncated: diagnostics.limitsReached.length > 0,
      elements,
      diagnostics,
    };
    while (new TextEncoder().encode(JSON.stringify(data)).length > 200_000) {
      data.truncated = true;
      if (data.text.length)
        data.text = data.text.slice(0, Math.floor(data.text.length * 0.75));
      else data.elements.pop();
    }
    return data;
  }
  // Cleanup is a fixed internal operation, never an MCP method. The token
  // binds the MAIN-world adapter to the exact approved isolated-world node.
  if (operation === "finishEditor") {
    const pending = globalThis[`${key}_editor`];
    if (!pending || pending.token !== params.token)
      throw new Error("Editor transaction unavailable");
    delete globalThis[`${key}_editor`];
    pending.node.removeAttribute("data-cbb-editor-target");
    return {
      valid:
        pending.node.isConnected &&
        pending.node.ownerDocument === pending.document &&
        contextValid(pending.contexts) &&
        allowed(pending.node) &&
        fingerprint(pending.node) === pending.fingerprint,
    };
  }
  const state = globalThis[key];
  if (!state || state.snapshotId !== params.snapshotId)
    throw new Error("Stale snapshot; read again");
  const target = state.nodes.get(params.elementId);
  const targetValid = () =>
    target &&
    target.node.ownerDocument === target.document &&
    contextValid(target.contexts) &&
    allowed(target.node) &&
    fingerprint(target.node) === target.fingerprint;
  if (!targetValid())
    throw new Error(
      "Target or containing frame/shadow root changed; read again",
    );
  if (
    params.sessionToken &&
    (params.sessionToken !== target.sessionToken ||
      !(params.notebookSession ? notebookMethods : sessionMethods)(
        target.node,
        target.contexts,
      ).includes(operation === "prepareEditor" ? "fill" : operation))
  )
    throw new Error("Session control changed or now requires approval");
  const node = target.node,
    view = realm(node);
  const sessionStillEligible = () =>
    !params.sessionToken ||
    (params.notebookSession ? notebookMethods : sessionMethods)(
      node,
      target.contexts,
    ).includes(operation === "prepareEditor" ? "fill" : operation);
  // Consume before dispatch: a handler can mutate the page or throw. Never
  // leave a partially executed action available for replay.
  if (!["fill", "click", "prepareEditor"].includes(operation))
    throw new Error("Unsupported page operation");
  delete globalThis[key];
  if (operation === "prepareEditor") {
    if (
      !isMonaco(node) ||
      !fillable(node) ||
      node.ownerDocument !== document ||
      target.contexts.some((context) => context.kind === "frame") ||
      node.hasAttribute("data-cbb-editor-target") ||
      typeof params.text !== "string" ||
      params.text.length > 10_000
    )
      throw new Error("Unsupported editor target; no source changed");
    const token = crypto.randomUUID();
    globalThis[`${key}_editor`] = { ...target, token };
    node.setAttribute("data-cbb-editor-target", token);
    return { token };
  }
  if (operation === "fill") {
    if (isMonaco(node))
      throw new Error("Code editors require verified editor input");
    if (
      !fillable(node) ||
      typeof params.text !== "string" ||
      params.text.length > 10_000
    )
      throw new Error("Field is not an ordinary editable text field");
    const proto =
      node instanceof view.HTMLTextAreaElement
        ? view.HTMLTextAreaElement.prototype
        : view.HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value").set.call(node, params.text);
    node.dispatchEvent(
      new view.Event("input", { bubbles: true, composed: true }),
    );
    node.dispatchEvent(
      new view.Event("change", { bubbles: true, composed: true }),
    );
  } else {
    // Some menu libraries listen to mouseup rather than click. These remain
    // synthetic events, not trusted pointer input or browser user activation.
    const rect = node.getBoundingClientRect();
    const dispatchedEvents = [];
    const partial = () => ({
      completed: false,
      operation,
      dispatchedEvents,
      requiresInspection: true,
      reason:
        "Target changed after dispatch; read the page before another action",
    });
    for (const type of ["mousedown", "mouseup"]) {
      if (!targetValid() || !sessionStillEligible()) return partial();
      node.dispatchEvent(
        new view.MouseEvent(type, {
          bubbles: true,
          composed: true,
          cancelable: true,
          view,
          button: 0,
          buttons: type === "mousedown" ? 1 : 0,
          clientX: rect.left + rect.width / 2,
          clientY: rect.top + rect.height / 2,
          detail: 1,
        }),
      );
      dispatchedEvents.push(type);
    }
    if (!targetValid() || !sessionStillEligible()) return partial();
    node.click();
  }
  return { completed: true, operation };
}
