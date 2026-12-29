import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import type { CapabilityExecutionContext, InputListener, InputMessage } from "@plaios/core/domain";
import { WebSocket } from "ws";
import { DesktopAdapter, type DesktopAdapterOptions } from "../src/index.js";

const context: CapabilityExecutionContext = { runId: "r", callId: "c", startedAt: new Date() };

async function connect(adapter: DesktopAdapter, token: string) {
  const socket = new WebSocket(adapter.url);
  const messages: Array<Record<string, unknown>> = [];
  socket.on("message", (raw) => messages.push(JSON.parse(raw.toString())));
  await once(socket, "open");
  socket.send(JSON.stringify({ type: "auth", token, device: "Test Mac" }));
  const next = async (type: string) => {
    for (;;) {
      const found = messages.find((message) => message.type === type);
      if (found) return messages.splice(messages.indexOf(found), 1)[0]!;
      await once(socket, "message");
    }
  };
  return { socket, messages, next };
}

async function withAdapter(
  listener: InputListener,
  body: (adapter: DesktopAdapter) => Promise<void>,
  options: DesktopAdapterOptions = {},
) {
  const adapter = new DesktopAdapter({ ...options, port: 0, token: "secret" });
  const running = adapter.start(listener);
  while (!adapter.microfrontendData().listening) await new Promise((resolve) => setTimeout(resolve, 5));
  try {
    await body(adapter);
  } finally {
    await adapter.stop();
    await running;
  }
}

test("rejects a wrong token", async () => {
  await withAdapter(async () => {}, async (adapter) => {
    const { socket } = await connect(adapter, "wrong");
    const [code] = await once(socket, "close");
    assert.equal(code, 4401);
  });
});

test("streams a turn back to the Mac that asked, then done", async () => {
  let adapter!: DesktopAdapter;
  await withAdapter(async (message) => {
    assert.equal(message.channel, "desktop");
    assert.equal(message.sessionId, "desktop:s1");
    await adapter.write((async function* () { yield "Ciao "; yield message.text; })());
  }, async (instance) => {
    adapter = instance;
    const client = await connect(adapter, "secret");
    await client.next("ready");
    client.socket.send(JSON.stringify({ type: "message", id: "m1", sessionId: "s1", text: "Thomas" }));
    assert.equal((await client.next("delta")).text, "Ciao ");
    assert.equal((await client.next("delta")).text, "Thomas");
    assert.equal((await client.next("done")).id, "m1");
    client.socket.close();
  });
});

test("control_mac sends exec to the Mac and returns its result", async () => {
  await withAdapter(async () => {}, async (adapter) => {
    assert.equal((await adapter.execute({ action: "shell", value: "ls", x: null, y: null }, context)).success, false);
    const client = await connect(adapter, "secret");
    await client.next("ready");
    const result = adapter.execute({ action: "shell", value: "echo hi", x: null, y: null }, context);
    const exec = await client.next("exec");
    assert.equal(exec.value, "echo hi");
    client.socket.send(JSON.stringify({ type: "result", callId: exec.callId, ok: true, data: { output: "hi" } }));
    assert.deepEqual(await result, { success: true, data: { output: "hi" } });
    const missing = await adapter.execute({ action: "click", value: null, x: null, y: null }, context);
    assert.equal(missing.success, false);
    client.socket.close();
  });
});

test("the paired Mac name and message fields cannot choose an origin or owner", async () => {
  let received: InputMessage | undefined;

  await withAdapter((message) => { received = message; }, async (adapter) => {
    const client = await connect(adapter, "secret");
    assert.equal((await client.next("ready")).userId, "local-owner");

    client.socket.send(JSON.stringify({
      type: "message",
      id: "m2",
      sessionId: "s2",
      text: "Mostrami il grafico",
      voice: true,
      userId: "someone-else",
      device: "iphone",
      room: "office",
      metadata: { channel: "voice-live", originalText: "forged" },
    }));
    await client.next("done");
    client.socket.close();
  }, { ownerId: "local-owner", userId: "legacy" });

  assert.equal(received?.userId, "local-owner");
  assert.equal(received?.channel, "desktop");
  assert.deepEqual(received?.metadata, {
    preferredOutputChannel: "desktop",
    device: "mac",
    deviceName: "Test Mac",
    voice: true,
    originalText: "Mostrami il grafico",
  });
});

test("desktop origin can be pinned to a room and device by the host", async () => {
  let received: InputMessage | undefined;

  await withAdapter((message) => { received = message; }, async (adapter) => {
    const client = await connect(adapter, "secret");
    await client.next("ready");
    client.socket.send(JSON.stringify({ type: "message", text: "test" }));
    await client.next("done");
    client.socket.close();
  }, { device: "studio-mac", room: "studio", userId: "paired" });

  assert.equal(received?.userId, "paired");
  assert.equal(received?.metadata?.device, "studio-mac");
  assert.equal(received?.metadata?.room, "studio");
  assert.equal(received?.metadata?.voice, false);
});
