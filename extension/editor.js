// Fixed MAIN-world adapter. Never accepts JavaScript, selectors, model IDs or
// expressions from the client. All page APIs/results remain untrusted.
export function replaceMonacoSource(token, text) {
  if (
    !/^[0-9a-f-]{36}$/.test(token) ||
    typeof text !== "string" ||
    text.length > 10_000
  )
    return { verified: false, reason: "Invalid editor transaction" };
  const stack = [
    { iterator: [document.documentElement][Symbol.iterator](), depth: 0 },
  ];
  const matches = [];
  let visited = 0,
    roots = 0;
  while (stack.length && visited < 20_000) {
    const current = stack.at(-1),
      next = current.iterator.next();
    if (next.done) {
      stack.pop();
      continue;
    }
    const node = next.value;
    visited++;
    if (node.nodeType !== 1) continue;
    if (node.getAttribute("data-cbb-editor-target") === token)
      matches.push(node);
    if (current.depth >= 256)
      return { verified: false, reason: "Editor traversal depth exceeded" };
    if (node.shadowRoot && ++roots > 512)
      return { verified: false, reason: "Editor root budget exceeded" };
    stack.push({
      iterator: (node.shadowRoot?.children || node.children)[Symbol.iterator](),
      depth: current.depth + 1,
    });
  }
  if (stack.length || matches.length !== 1)
    return {
      verified: false,
      reason: "Editor target missing, ambiguous or beyond scan budget",
    };
  const node = matches[0];
  if (
    !node.matches("textarea.inputarea,.native-edit-context") ||
    !node.closest(".monaco-editor") ||
    !node.isConnected ||
    node.disabled ||
    node.readOnly
  )
    return { verified: false, reason: "Editor target changed" };
  const api = globalThis.monaco?.editor;
  if (typeof api?.getEditors !== "function")
    return {
      verified: false,
      reason: "Unsupported editor: public Monaco getEditors API unavailable",
    };
  const editors = api.getEditors();
  if (!Array.isArray(editors) || editors.length > 256)
    return { verified: false, reason: "Unsupported editor registry" };
  const candidates = editors.filter((editor) =>
    editor.getDomNode()?.contains(node),
  );
  if (candidates.length !== 1)
    return {
      verified: false,
      reason: "Editor does not uniquely match the approved control",
    };
  const editor = candidates[0],
    model = editor.getModel();
  if (
    !model ||
    model.isDisposed() ||
    editor.getOption(globalThis.monaco.editor.EditorOption.readOnly) ||
    editor.getOption(globalThis.monaco.editor.EditorOption.domReadOnly)
  )
    return {
      verified: false,
      reason: "Editor model is unavailable or read-only",
    };
  if (model.getValueLength() > 10_000)
    return {
      verified: false,
      reason: "Existing source exceeds 10,000 characters; no source changed",
    };
  // Monaco stores LF or CRLF consistently. Refuse ambiguous input rather than
  // claiming byte-for-byte verification after silent newline conversion.
  if (text.includes("\r"))
    return { verified: false, reason: "Editor input requires LF newlines" };
  editor.pushUndoStop();
  const applied = editor.executeEdits("codex-browser-bridge", [
    {
      range: model.getFullModelRange(),
      text,
      forceMoveMarkers: true,
    },
  ]);
  editor.pushUndoStop();
  const sameModel = editor.getModel() === model && !model.isDisposed();
  const storedSource =
    sameModel && model.getValueLength() <= 10_000 ? model.getValue(1) : null; // LF preference.
  return {
    applied: !!applied,
    verified:
      !!applied && sameModel && node.isConnected && storedSource === text,
    storedSource,
    reason: "Readback from the page's Monaco model; page APIs can interfere",
  };
}
