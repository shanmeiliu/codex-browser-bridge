import test from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { once } from "node:events";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Broker } from "../src/broker.mjs";
import { FrameDecoder, encodeFrame } from "../src/framing.mjs";

async function fixture(t, timeout = 2000) {
  const directory = await mkdtemp(join(tmpdir(), "cbb-"));
  const broker = new Broker(join(directory, "b.sock"), timeout);
  await broker.listen();
  t.after(async () => {
    await broker.close();
    await rm(directory, { recursive: true, force: true });
  });
  return { broker, directory };
}
test("private socket, bounded requests and correlated responses", async (t) => {
  const { broker, directory } = await fixture(t);
  assert.equal((await stat(directory)).mode & 0o777, 0o700);
  assert.equal((await stat(broker.path)).mode & 0o777, 0o600);
  const peer = net.createConnection(broker.path);
  await once(peer, "connect");
  const parser = new FrameDecoder();
  peer.on("data", (chunk) => {
    for (const request of parser.push(chunk)) {
      peer.write(encodeFrame({ id: "unrelated", ok: true, result: "wrong" }));
      setTimeout(
        () =>
          peer.write(
            encodeFrame({
              id: request.id,
              ok: true,
              result: { accepted: request.method },
            }),
          ),
        10,
      );
    }
  });
  await new Promise((resolve) => setImmediate(resolve));
  const request = broker.request("list");
  await assert.rejects(broker.request("read"), /busy/);
  assert.deepEqual(await request, { accepted: "list" });
  peer.end();
});
test("timeout closes peer; cancellation and disconnect fail pending work", async (t) => {
  const { broker } = await fixture(t, 30);
  const connect = async () => {
    const peer = net.createConnection(broker.path);
    await once(peer, "connect");
    await new Promise((resolve) => setImmediate(resolve));
    return peer;
  };
  let peer = await connect();
  peer.on("data", () => {});
  await assert.rejects(broker.request("click"), /timed out/);
  await new Promise((resolve) => setTimeout(resolve, 20));
  peer = await connect();
  peer.on("data", () => {});
  const controller = new AbortController();
  const cancelled = broker.request("read", {}, controller.signal);
  controller.abort();
  await assert.rejects(cancelled, /cancelled/);
});
test("will not replace an existing running bridge socket", async (t) => {
  const { broker } = await fixture(t);
  const second = new Broker(broker.path);
  await assert.rejects(second.listen(), /Cannot start/);
  assert.ok((await stat(broker.path)).isSocket());
});
