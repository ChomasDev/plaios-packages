import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { access, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";

import { DisconnectReason } from "@whiskeysockets/baileys";

import { BaileysTransport, type WhatsappTransportHandlers } from "../src/index.js";

type Driver = NonNullable<ConstructorParameters<typeof BaileysTransport>[1]>;

function gate() {
  let release!: () => void;
  const wait = new Promise<void>((done) => { release = done; });

  return { wait, release };
}

async function setup(t: TestContext, config: {
  load?: () => Promise<void>;
  save?: (directory: string) => Promise<void>;
  pair?: () => Promise<string>;
  end?: () => Promise<void>;
} = {}) {
  const temp = await mkdtemp(join(tmpdir(), "fake-device-"));
  const directory = join(temp, "session");
  const sockets: EventEmitter[] = [];
  const states: string[] = [];
  const messages: string[] = [];
  let ended = 0;
  let saved = 0;
  const handlers: WhatsappTransportHandlers = {
    onMessage(message) { messages.push(message.text); },
    onState(state) { states.push(state); },
  };

  const driver = {
    async useMultiFileAuthState(path: string) {
      assert.equal(path, directory);
      await config.load?.();
      return {
        state: {},
        async saveCreds() {
          saved++;
          await config.save?.(directory);
        },
      };
    },
    makeWASocket() {
      const ev = new EventEmitter();
      sockets.push(ev);
      return {
        ev,
        async end() { ended++; await config.end?.(); },
        requestPairingCode: config.pair,
      };
    },
  } as unknown as Driver;
  const transport = new BaileysTransport(directory, driver);
  t.after(async () => {
    try { await transport.close(); }
    finally { await rm(temp, { recursive: true, force: true }); }
  });

  return { transport, handlers, sockets, states, messages, directory, ended: () => ended, saved: () => saved };
}

test("closing while authentication is loading prevents creation of a socket", async (t) => {
  const entered = gate();
  const ready = gate();
  const { transport, handlers, sockets } = await setup(t, {
    async load() {
      entered.release();
      await ready.wait;
    },
  });
  const opening = transport.connect(handlers);
  await entered.wait;
  const stopping = transport.close();
  ready.release();
  await Promise.all([opening, stopping]);
  assert.equal(sockets.length, 0);
});

test("old socket callbacks and pairing results cannot reach a replacement connection", async (t) => {
  const ready = gate();
  const { transport, handlers, sockets, states, messages, saved, ended } = await setup(t, {
    async pair() {
      await ready.wait;
      return "late-code";
    },
  });
  await transport.connect(handlers);
  const old = sockets[0]!;
  const onState = old.listeners("connection.update")[0]!;
  const onMessage = old.listeners("messages.upsert")[0]!;
  const onCredentials = old.listeners("creds.update")[0]!;
  const pending = transport.requestPairingCode("390000000000");
  await transport.close();
  await transport.connect(handlers);
  ready.release();
  await assert.rejects(pending);
  assert.deepEqual(old.eventNames(), []);
  assert.equal(ended(), 1);
  const event = {
    type: "notify",
    messages: [{ key: { remoteJid: "390000000000@s.whatsapp.net" }, message: { conversation: "test-message" } }],
  };
  onState({ connection: "open" });
  onMessage(event);
  onCredentials({});
  assert.deepEqual(states, ["connecting", "connecting"]);
  assert.deepEqual(messages, []);
  sockets[1]!.emit("messages.upsert", event);
  await transport.close();
  assert.equal(ended(), 2);
  assert.equal(saved(), 0);
  assert.deepEqual(messages, ["test-message"]);
});

test("logout drains earlier credential writes, deletes only the session and never reconnects after close", async (t) => {
  const saving = gate();
  const ready = gate();
  const { transport, handlers, sockets, directory, states, saved } = await setup(t, {
    async save(path) {
      saving.release();
      await ready.wait;
      await writeFile(join(path, "synthetic"), "fixture");
    },
  });
  await transport.connect(handlers);
  const socket = sockets[0]!;
  socket.emit("creds.update", {});
  await saving.wait;
  socket.emit("connection.update", {
    connection: "close", lastDisconnect: { error: { output: { statusCode: DisconnectReason.loggedOut } } },
  });
  socket.emit("creds.update", {});
  const stopped = transport.close();
  ready.release();
  await stopped;
  assert.equal(saved(), 1);
  assert.deepEqual(states, ["connecting", "logged-out"]);
  await assert.rejects(access(directory), { code: "ENOENT" });
  await transport.connect(handlers);
  assert.equal(sockets.length, 2);
  await access(directory);
});

test("one socket per device and no reconnect timer left after shutdown", async (t) => {
  const { transport, handlers, sockets, states } = await setup(t);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  await transport.connect(handlers);
  await assert.rejects(transport.connect(handlers));
  sockets[0]!.emit("connection.update", { connection: "close" });
  await transport.close();
  t.mock.timers.tick(6_000);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(states, ["connecting", "closed"]);
  assert.equal(sockets.length, 1);
});

test("QR pairing saves the session before reconnecting after restartRequired", async (t) => {
  const saving = gate();
  const resume = gate();
  const reloading = gate();
  let loads = 0;
  const { transport, handlers, sockets, states, directory } = await setup(t, {
    async load() {
      if (++loads === 2) reloading.release();
    },
    async save(path) {
      saving.release();
      await resume.wait;
      await writeFile(join(path, "paired"), "fixture");
    },
  });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  await transport.connect(handlers);
  const socket = sockets[0]!;
  socket.emit("connection.update", { qr: "synthetic-qr" });
  socket.emit("creds.update", {});
  socket.emit("connection.update", { isNewLogin: true, qr: undefined });
  socket.emit("connection.update", {
    connection: "close",
    lastDisconnect: { error: { output: { statusCode: DisconnectReason.restartRequired } } },
  });
  await saving.wait;
  t.mock.timers.tick(3_000);
  await new Promise<void>((resolve) => setImmediate(resolve));
  const premature = loads !== 1 || states.at(-1) !== "closed";
  resume.release();
  await reloading.wait;
  await access(join(directory, "paired"));

  assert.equal(premature, false);
  assert.equal(sockets.length, 2);
  sockets[1]!.emit("connection.update", { connection: "open" });
  assert.deepEqual(states, ["connecting", "qr", "closed", "connecting", "open"]);
});

test("a replacement socket waits for the previous asynchronous end to finish", async (t) => {
  const ending = gate();
  const ready = gate();
  const { transport, handlers, sockets } = await setup(t, {
    async end() {
      ending.release();
      await ready.wait;
    },
  });
  await transport.connect(handlers);
  let closed = false;
  const closing = transport.close().then(() => { closed = true; });
  await ending.wait;
  const opening = transport.connect(handlers);
  await new Promise<void>((resolve) => setImmediate(resolve));
  const premature = closed || sockets.length > 1;
  ready.release();
  await Promise.all([opening, closing]);
  assert.equal(premature, false);
  assert.equal(sockets.length, 2);
});
