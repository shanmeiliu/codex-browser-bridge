import test from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { once } from "node:events";
import { mkdtemp, rm, stat, symlink } from "node:fs/promises";
import { join } from "node:path";
import { Broker } from "../src/broker.mjs";
import { Router } from "../src/router.mjs";
import { encodeFrame } from "../src/framing.mjs";
const tick = () => new Promise((resolve) => setTimeout(resolve, 2));
async function until(fn) {
  for (let i = 0; i < 200; i++) {
    const value = fn();
    if (value) return value;
    await tick();
  }
  throw Error("Expected event did not arrive");
}
async function fixture(t, timeout = 2000, ready = true) {
  const directory = await mkdtemp("/tmp/cbb-router-");
  const events = [];
  const clients = [];
  const router = new Router(
    join(directory, "b.sock"),
    (m) => events.push(m),
    (m) => {
      throw Error(m);
    },
    timeout,
  );
  await router.listen();
  if (ready) router.browserMessage({ event: "ready", version: 2 });
  const client = () => {
    const c = new Broker(router.path, timeout);
    clients.push(c);
    return c;
  };
  t.after(async () => {
    for (const c of clients) c.close();
    await router.close();
    await rm(directory, { recursive: true, force: true });
  });
  return { directory, events, router, client };
}
test("native broker owns a private socket and refuses collisions and symlink directories", async (t) => {
  const { directory, router } = await fixture(t);
  assert.equal((await stat(directory)).mode & 0o777, 0o700);
  assert.equal((await stat(router.path)).mode & 0o777, 0o600);
  const second = new Router(
    router.path,
    () => {},
    () => {},
  );
  await assert.rejects(second.listen(), /EADDRINUSE/);
  await second.close();
  assert.ok((await stat(router.path)).isSocket());
  await symlink(directory, join(directory, "link"));
  await assert.rejects(
    new Router(
      join(directory, "link", "x.sock"),
      () => {},
      () => {},
    ).listen(),
    /symlink/,
  );
});
test("two MCP clients route separately and cancellation preserves other clients", async (t) => {
  const { router, events, client } = await fixture(t);
  const a = client(),
    b = client();
  const sa = await a.status(),
    sb = await b.status();
  assert.equal(sa.connected, true);
  assert.notEqual(sa.clientId, sb.clientId);
  const pending = a.request("read", { clientId: sb.clientId });
  await tick();
  const forwarded = await until(() => events.find((e) => e.method === "read"));
  assert.equal(forwarded.clientId, sa.clientId);
  await assert.rejects(b.request("list"), /busy/);
  router.browserMessage({ id: "wrong", ok: true, result: "wrong" });
  router.browserMessage({ id: forwarded.id, ok: true, result: "only A" });
  assert.equal(await pending, "only A");
  const controller = new AbortController();
  const cancelled = a.request("click", {}, controller.signal);
  await tick();
  const held = await until(() => events.find((e) => e.method === "click"));
  controller.abort();
  await assert.rejects(cancelled, /cancelled/);
  for (
    let i = 0;
    i < 20 &&
    !events.some(
      (e) => e.event === "clients" && !e.clientIds.includes(sa.clientId),
    );
    i++
  )
    await tick();
  assert.equal((await b.status()).clientId, sb.clientId);
  await assert.rejects(b.request("list"), /busy/);
  router.browserMessage({
    id: held.id,
    ok: false,
    error: "owner disconnected",
  });
  const next = b.request("list");
  await tick();
  router.browserMessage({
    id: (await until(() => events.findLast((e) => e.method === "list"))).id,
    ok: true,
    result: [],
  });
  assert.deepEqual(await next, []);
});
test("client limit, explicit disconnect and new client identities are enforced", async (t) => {
  const { router, client } = await fixture(t);
  const active = [];
  for (let i = 0; i < 8; i++) {
    const c = client();
    active.push([c, await c.status()]);
  }
  assert.equal((await client().status()).connected, false);
  router.browserMessage({
    event: "disconnectClient",
    clientId: active[0][1].clientId,
  });
  for (let i = 0; i < 10; i++) await tick();
  const next = await active[0][0].status();
  assert.equal(next.connected, true);
  assert.notEqual(next.clientId, active[0][1].clientId);
  assert.equal((await active[1][0].status()).clientId, active[1][1].clientId);
});
test("malformed client frames close only that connection", async (t) => {
  const { router, client, events } = await fixture(t);
  const a = client();
  const status = await a.status();
  const raw = net.createConnection(router.path);
  await once(raw, "connect");
  raw.resume();
  const closed = once(raw, "close");
  raw.write(Buffer.alloc(4));
  await closed;
  const second = net.createConnection(router.path);
  await once(second, "connect");
  second.resume();
  const secondClosed = once(second, "close");
  second.write(
    Buffer.concat([
      encodeFrame({ id: 3 }),
      encodeFrame({ id: "ignored", method: "read", params: {} }),
    ]),
  );
  await secondClosed;
  assert.equal(
    events.some((e) => e.method === "read"),
    false,
    "no dispatch after malformed input closed the client",
  );
  assert.equal((await a.status()).clientId, status.clientId);
});

test("an unresponsive browser triggers bounded fail-closed recovery", async (t) => {
  const { router, client } = await fixture(t);
  const messages = [];
  router.timeoutMs = 25;
  router.failBrowser = (message) => messages.push(message);
  const a = client();
  await a.status();
  const work = a.request("read");
  await until(() => messages[0]);
  assert.match(messages[0], /timed out/);
  a.close();
  await assert.rejects(work, /shutting down/);
});

test("browser operations fail closed until extension ownership handshake", async (t) => {
  const { router, client, events } = await fixture(t, 2000, false);
  const a = client();
  assert.equal((await a.status()).connected, false);
  await assert.rejects(a.request("list"), /protocol not ready/);
  assert.equal(
    events.some((e) => e.method),
    false,
  );
  assert.throws(
    () => router.browserMessage({ event: "ready", version: 1 }),
    /Incompatible/,
  );
  router.browserMessage({ event: "ready", version: 2 });
  assert.equal((await a.status()).connected, true);
});
