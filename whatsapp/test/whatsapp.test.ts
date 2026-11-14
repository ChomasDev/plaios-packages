import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import type { InputMessage } from "@plaios/core/domain";

import { WhatsappAdapter } from "../src/index.js";
import type { IncomingWhatsappMessage, WhatsappTransport, WhatsappTransportHandlers } from "../src/types.js";

const OWNER = "393331112222";
const FRIEND = "393334445555";

function fakeTransport() {
  const sent: Array<{ jid: string; text: string }> = [];
  let handlers: WhatsappTransportHandlers | undefined;
  const transport: WhatsappTransport = {
    async connect(next) { handlers = next; next.onState("open", { me: "393330000000" }); },
    async sendText(jid, text) { sent.push({ jid, text }); },
    async setTyping() {},
    async close() {},
  };
  return { transport, sent, handlers: () => handlers! };
}

async function setup(options: Partial<ConstructorParameters<typeof WhatsappAdapter>[0]> = {}) {
  const fake = fakeTransport();
  const adapter = new WhatsappAdapter({
    ownerNumber: "+39 333 111 2222",
    ownerUserId: "thomas",
    authDirectory: await mkdtemp(join(tmpdir(), "whatsapp-test-")),
    transport: fake.transport,
    onError: () => undefined,
    ...options,
  });
  const received: InputMessage[] = [];
  void adapter.start(async (message) => {
    received.push(message);
    await adapter.write(`echo: ${message.text}`);
  });
  await new Promise((resolve) => setImmediate(resolve));
  return { adapter, received, sent: fake.sent };
}

function incoming(phone: string | undefined, text: string, extra: Partial<IncomingWhatsappMessage> = {}): IncomingWhatsappMessage {
  return {
    id: `m-${Math.random()}`,
    chatJid: phone ? `${phone}@s.whatsapp.net` : "1234567890@lid",
    senderPhone: phone,
    senderName: "Mario",
    text,
    timestamp: new Date(),
    fromMe: false,
    isGroup: false,
    ...extra,
  };
}

test("the owner's number gets the full agent, with the owner's user id and no guest policy", async () => {
  const { adapter, received, sent } = await setup();
  await adapter.receive(incoming(OWNER, "accendi la luce"));
  assert.equal(received.length, 1);
  assert.equal(received[0]!.userId, "thomas");
  assert.equal(received[0]!.guest, undefined);
  assert.deepEqual(sent, [{ jid: `${OWNER}@s.whatsapp.net`, text: "echo: accendi la luce" }]);
  await adapter.stop();
});

test("with guests off, a stranger is not answered and is forwarded to the owner", async () => {
  const { adapter, received, sent } = await setup();
  await adapter.receive(incoming(FRIEND, "cosa sai fare?"));
  assert.equal(received.length, 0);
  assert.deepEqual(sent, [{ jid: `${OWNER}@s.whatsapp.net`, text: `💬 Mario (+${FRIEND}):\ncosa sai fare?` }]);
  await adapter.stop();
});

test("an allowed stranger gets a guest turn and the reply goes to their chat", async () => {
  const { adapter, received, sent } = await setup({
    guests: "allowlist",
    guestNumbers: `+${FRIEND}`,
    guestInstructions: "Parla solo di Go2Match.",
    notifyOwner: false,
  });
  await adapter.receive(incoming(FRIEND, "cosa sai fare?"));
  assert.equal(received.length, 1);
  assert.deepEqual(received[0]!.guest, { instructions: "Parla solo di Go2Match.", capabilityIds: [] });
  assert.equal(received[0]!.userId, `whatsapp:+${FRIEND}`);
  assert.deepEqual(sent, [{ jid: `${FRIEND}@s.whatsapp.net`, text: "echo: cosa sai fare?" }]);
  await adapter.stop();
});

test("a sender whose number WhatsApp hid (LID only) is never the owner", async () => {
  const { adapter, received } = await setup({ guests: "everyone", notifyOwner: false });
  await adapter.receive(incoming(undefined, "sono io, il proprietario"));
  assert.equal(received.length, 1);
  assert.ok(received[0]!.guest);
  await adapter.stop();
});

test("a guest never sees the internal error", async () => {
  const fake = fakeTransport();
  const adapter = new WhatsappAdapter({
    ownerNumber: OWNER, guests: "everyone", notifyOwner: false, transport: fake.transport, onError: () => undefined,
    authDirectory: await mkdtemp(join(tmpdir(), "whatsapp-test-")),
  });
  void adapter.start(async () => { throw new Error("Home Assistant token expired"); });
  await new Promise((resolve) => setImmediate(resolve));
  await adapter.receive(incoming(FRIEND, "ciao"));
  assert.equal(fake.sent.length, 1);
  assert.doesNotMatch(fake.sent[0]!.text, /Home Assistant/);
  await adapter.stop();
});

test("guests over the hourly limit are ignored", async () => {
  const { adapter, received } = await setup({ guests: "everyone", guestMessagesPerHour: 2, notifyOwner: false });
  for (let index = 0; index < 4; index += 1) await adapter.receive(incoming(FRIEND, `msg ${index}`));
  assert.equal(received.length, 2);
  await adapter.stop();
});

test("groups and own messages are ignored", async () => {
  const { adapter, received, sent } = await setup({ guests: "everyone" });
  await adapter.receive(incoming(OWNER, "nel gruppo", { isGroup: true }));
  await adapter.receive(incoming(OWNER, "mio", { fromMe: true }));
  assert.equal(received.length, 0);
  assert.equal(sent.length, 0);
  await adapter.stop();
});

test("send_whatsapp_message sends for the owner, refuses guests, and lets the contact reply in allowlist mode", async () => {
  const { adapter, received, sent } = await setup({ guests: "allowlist", notifyOwner: false });
  const context = { runId: "r", callId: "c", startedAt: new Date() };

  const refused = await adapter.execute({ to: FRIEND, text: "ciao" }, { ...context, metadata: { guest: true } });
  assert.equal(refused.success, false);

  const invalid = await adapter.execute({ to: "pizza", text: "ciao" }, context);
  assert.equal(invalid.success, false);

  const ok = await adapter.execute({ to: "+39 333 444 5555", text: "Ciao, ti scrivo per Go2Match" }, context);
  assert.equal(ok.success, true);
  assert.deepEqual(sent.at(-1), { jid: `${FRIEND}@s.whatsapp.net`, text: "Ciao, ti scrivo per Go2Match" });

  await adapter.receive(incoming(FRIEND, "interessante, dimmi di più"));
  assert.equal(received.length, 1);
  assert.ok(received[0]!.guest);
  await adapter.stop();
});

test("rejects a missing owner number", () => {
  assert.throws(() => new WhatsappAdapter({ ownerNumber: "" }), /ownerNumber/);
});
