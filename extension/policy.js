export const GRANT_MS = 15 * 60_000;
export const APPROVAL_MS = 60_000;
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
