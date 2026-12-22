export const GRANT_MS = 15 * 60_000;
export const APPROVAL_MS = 60_000;
export const SESSION_MS = 10 * 60_000;
export const SESSION_ACTIONS = 50;
export function startNotebookSession(grant, authorization, now = Date.now()) {
  const url = new URL(grant.url);
  if (
    url.origin !== "https://colab.research.google.com" ||
    !/^\/(drive|notebooks)\/[A-Za-z0-9_-]+$/.test(url.pathname)
  )
    throw new Error("Chat sessions support a shared Colab notebook only");
  if (
    typeof authorization !== "string" ||
    authorization.trim().length < 10 ||
    authorization.length > 1000
  )
    throw new Error(
      "Provide the user's explicit chat authorization (10–1000 characters)",
    );
  return {
    kind: "notebook",
    allowed: new Set(),
    expiresAt: Math.min(grant.expiresAt, now + SESSION_MS),
    remaining: SESSION_ACTIONS,
  };
}
export function startSession(grant, choices, now = Date.now()) {
  if (!Array.isArray(choices) || !choices.length || choices.length > 20)
    throw new Error("Select between one and twenty reviewed controls");
  const allowed = new Set();
  for (const choice of choices) {
    const element = grant.snapshot?.elements.find(
      (item) => item.sessionToken === choice.token,
    );
    if (!element?.sessionMethods?.includes(choice.method))
      throw new Error("Control changed or is not eligible; review again");
    allowed.add(`${choice.token}:${choice.method}`);
  }
  return {
    allowed,
    expiresAt: Math.min(grant.expiresAt, now + SESSION_MS),
    remaining: SESSION_ACTIONS,
  };
}
export function sessionAllows(grant, element, method, now = Date.now()) {
  return !!(
    grant.session &&
    grant.expiresAt > now &&
    grant.session.expiresAt > now &&
    grant.session.remaining > 0 &&
    (grant.session.kind === "notebook"
      ? element.notebookMethods?.includes(method)
      : element.sessionMethods?.includes(method) &&
        grant.session.allowed.has(`${element.sessionToken}:${method}`))
  );
}
export function publicUrl(raw) {
  const url = new URL(raw);
  if (
    !["https:", "http:"].includes(url.protocol) ||
    url.username ||
    url.password
  )
    throw new Error("Only ordinary HTTP(S) pages can be shared");
  return (url.origin + url.pathname).slice(0, 4096); // Never expose query/hash credentials in tab metadata.
}
export function requireGrant(grants, id, now = Date.now()) {
  const grant = grants.get(id);
  if (!grant || grant.expiresAt <= now)
    throw new Error("Tab sharing expired or was revoked. Share the tab again.");
  return grant;
}
export function validateAction(grant, params, method) {
  if (!grant.snapshot || params.snapshotId !== grant.snapshot.snapshotId)
    throw new Error("Snapshot changed; read the tab again");
  const element = grant.snapshot.elements.find(
    (item) => item.id === params.elementId,
  );
  if (!element) throw new Error("Element not in the current snapshot");
  if (
    method === "fill" &&
    (!element.fillable ||
      typeof params.text !== "string" ||
      params.text.length > 10_000)
  )
    throw new Error("Invalid text field or text exceeds 10,000 characters");
  if (!["click", "fill"].includes(method))
    throw new Error("Unsupported action");
  return element;
}
