import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";

import { WhatsappAdapter, type WhatsappTransport, type WhatsappTransportHandlers } from "../src/index.js";

const ownerNumber = "390000000000";
const ownerId = "test-owner";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });

  return { promise, resolve };
}

async function fixture(t: TestContext, overrides: Partial<WhatsappTransport> = {}) {
  const authDirectory = await mkdtemp(join(tmpdir(), "relay-test-"));
  const started = deferred<void>();
  const handlers: WhatsappTransportHandlers[] = [];
  const sent: string[] = [];
  let closures = 0;
  const transport: WhatsappTransport = {
    async connect(next) {
      handlers.push(next);
      next.onState("qr", { qr: "test-qr" });
      started.resolve();
    },
    async close() { closures++; },
    async sendText(_jid, text) { sent.push(text); },
    async setTyping() {},
    ...overrides,
  };
  const adapter = new WhatsappAdapter({ ownerNumber, ownerId, authDirectory, transport, onError() {} });
  t.after(async () => {
    try { await adapter.stop(); }
    finally { await rm(authDirectory, { recursive: true, force: true }); }
  });

  return { adapter, started: started.promise, sent, handlers, closures: () => closures };
}

test("stop during initial contact loading cannot reconnect or close the device twice", async (t) => {
  const { adapter, handlers, closures } = await fixture(t);
  const running = adapter.start(() => {});
  await Promise.all([adapter.stop(), adapter.stop(), running]);
  assert.equal(closures(), 1);
  assert.equal(handlers.length, 0);
  assert.equal((await adapter.microfrontendData()).state, "idle");
});

test("old transport callbacks cannot reach a new listener after a stop during connect", async (t) => {
  const started = deferred<WhatsappTransportHandlers>();
  const release = deferred<void>();
  const { adapter } = await fixture(t, {
    async connect(handlers) {
      started.resolve(handlers);
      await release.promise;
      handlers.onState("open", { me: "old" });
    },
  });
  const first = adapter.start(() => {});
  const old = await started.promise;
  const closing = adapter.stop();
  release.resolve();
  await Promise.all([first, closing]);
  const state = await adapter.microfrontendData();
  assert.equal(state.state, "idle");
  assert.equal(state.me, undefined);
  let received = 0;
  const second = adapter.start(() => { received++; });
  old.onState("qr", { qr: "stale" });
  await old.onMessage({
    id: "old", text: "late", senderPhone: ownerNumber, chatJid: ownerNumber + "@s.whatsapp.net",
    fromMe: false, isGroup: false, timestamp: new Date(),
  });
  assert.equal(received, 0);
  assert.equal((await adapter.microfrontendData()).qr, undefined);
  await adapter.stop();
  await second;
});

test("pairing is single-flight, late codes are discarded and stale actions cannot reactivate the device", async (t) => {
  const requested = deferred<void>();
  const reply = deferred<string>();
  let pairs = 0;
  let logouts = 0;
  const { adapter, handlers, started } = await fixture(t, {
    async requestPairingCode() {
      pairs++;
      requested.resolve();
      return reply.promise;
    },
    async logout() { logouts++; },
  });
  const running = adapter.start(() => {});
  await started;
  const { actions } = await adapter.microfrontendData();
  const first = actions.pairingCode(ownerNumber);
  await requested.promise;
  const second = actions.pairingCode(ownerNumber);
  assert.ok((await actions.pairingCode("390000000001")).error);
  await Promise.all([adapter.stop(), running]);

  for (const result of await Promise.all([first, second])) {
    assert.equal(result.code, undefined);
    assert.ok(result.error);
  }

  reply.resolve("stale-code");
  assert.equal(pairs, 1);
  assert.equal((await actions.pairingCode(ownerNumber)).code, undefined);
  assert.equal((await actions.logout()).ok, false);
  assert.equal(logouts, 0);
  await assert.rejects(adapter.write("late"));
  assert.equal(handlers.length, 1);
  const restarted = adapter.start(() => {});
  await assert.rejects(actions.status());
  await adapter.stop();
  await restarted;
});

test("the first pairing and input share a socket and a linked device never reveals a late pairing code", async (t) => {
  const requested = deferred<void>();
  const reply = deferred<string>();
  let pairs = 0;
  const { adapter, handlers } = await fixture(t, {
    async requestPairingCode() {
      pairs++;
      requested.resolve();
      return reply.promise;
    },
  });
  const { actions } = await adapter.microfrontendData();
  const pairing = actions.pairingCode(ownerNumber);
  const running = adapter.start(() => {});
  await requested.promise;
  handlers[0]!.onState("open", { me: ownerNumber });
  reply.resolve("obsolete-code");
  assert.equal((await pairing).code, undefined);
  assert.equal((await actions.status()).qr, undefined);
  assert.ok((await actions.pairingCode(ownerNumber)).error);
  assert.equal(pairs, 1);
  assert.equal(handlers.length, 1);
  await adapter.stop();
  await running;
});

test("a guest cannot be promoted by a conflicting phone identity", async (t) => {
  const { adapter, handlers, started } = await fixture(t);
  let deliveries = 0;
  const running = adapter.start(() => { deliveries++; });
  await started;
  await handlers[0]!.onMessage({
    id: "inconsistent",
    text: "private",
    senderPhone: ownerNumber,
    chatJid: "390000000001@s.whatsapp.net",
    fromMe: false,
    isGroup: false,
    timestamp: new Date(),
  });
  assert.equal(deliveries, 0);
  await adapter.stop();
  await running;
});

test("a stopped stream cannot deliver to a later session and cancellation prevents sends", async (t) => {
  const { adapter, started, handlers, sent } = await fixture(t);
  const running = adapter.start(() => {});
  await started;
  handlers[0]!.onState("open");
  const result = await adapter.execute({ to: "owner", text: "cancelled" }, {
    userId: ownerId, signal: AbortSignal.abort(), runId: "r", callId: "c", startedAt: new Date(),
  });
  assert.equal(result.success, false);
  const release = deferred<void>();
  async function* stream() {
    await release.promise;
    yield "late";
  }
  const pending = adapter.write(stream());
  await Promise.all([adapter.stop(), running]);
  const restarted = adapter.start(() => {});
  release.resolve();
  await assert.rejects(pending);
  assert.deepEqual(sent, []);
  await adapter.stop();
  await restarted;
});
