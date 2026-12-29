import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import test from "node:test";

import { DefaultAgentLoop } from "@plaios/agent-loop";
import { InMemoryCapabilityDiscovery } from "@plaios/discovery-memory";
import { SQLiteDatabaseProvider } from "@plaios/sqlite";
import { TelegramAdapter } from "../dist/src/index.js";
import { TelegramInbox } from "../dist/src/inbox.js";
import { replyBubbles } from "../dist/src/replies.js";

function update(id, text, extra = {}) {
  return {
    update_id: id,
    message: { message_id: id, date: 1_700_000_000, text, from: { id: 44 }, chat: { id: 44 }, ...extra },
  };
}

function bot(options = {}, handlers = {}) {
  const calls = [];
  let nextMessageId = 501;
  const errors = [];
  const adapter = new TelegramAdapter({
    botToken: "111:dummy",
    chatId: "44",
    bubbleDelayMs: 0,
    onError: (error) => { errors.push(error); },
    ...options,
    async fetch(input, init) {
      const method = String(input).split("/").at(-1);
      const body = JSON.parse(init.body);
      calls.push({ method, body, at: Date.now() });
      if (handlers[method]) {
        const response = await handlers[method](body, init.signal);
        if (response instanceof Response) return response;
        if (response !== undefined) return Response.json({ ok: true, result: response });
      }
      if (method === "getUpdates") return wait(10_000, [], { signal: init.signal });
      return Response.json({ ok: true, result: method === "sendMessage" ? { message_id: nextMessageId++ } : true });
    },
  });
  const forMethod = (name) => calls.filter(({ method }) => method === name).map(({ body }) => body);
  return { adapter, calls, errors, sent: () => forMethod("sendMessage"), polls: () => forMethod("getUpdates") };
}

/** Close polling once all batches have arrived. start() must drain the accepted work. */
function scripted(batches, options) {
  let index = 0;
  const fixture = bot(options, {
    async getUpdates() {
      if (index < batches.length) return batches[index++];
      await fixture.adapter.stop();
      return [];
    },
  });
  return fixture;
}

test("a complete paragraph is sent before generation resumes, including split CRLF boundaries", { timeout: 2_000 }, async () => {
  const { adapter, sent } = bot();
  async function* content() {
    yield "Ho trovato due soluzioni.\r\n";
    assert.equal(sent().length, 0);
    yield "\r\n";
    assert.deepEqual(sent(), [{ chat_id: "44", text: "Ho trovato due soluzioni." }]);
    yield "La prima è gratuita.\n\nLa seconda costa meno tempo.\n\nTi interessa?";
  }
  await adapter.write(content());
  assert.deepEqual(sent().slice(1), [
    { chat_id: "44", text: "La prima è gratuita.", disable_notification: true },
    { chat_id: "44", text: "La seconda costa meno tempo.\n\nTi interessa?", disable_notification: true },
  ]);
});

test("keeps lists, fenced examples, short messages and opt-out replies intact", async () => {
  const { adapter, sent } = bot({ silentFollowups: false });
  await adapter.write("  \n\n  ");
  await adapter.write("Certo!");
  await adapter.write("Ti mancano:\n\n- pasta\n- mele\n\n```\nuno\n\ndue\n```\n\nFatto.");
  assert.deepEqual(sent().map((m) => m.text), [
    "Certo!", "Ti mancano:\n\n- pasta\n- mele", "```\nuno\n\ndue\n```", "Fatto.",
  ]);
  assert.ok(sent().every((m) => !m.disable_notification));
  const single = bot({ maxReplyBubbles: 1 });
  await single.adapter.write("Un solo\n\nmessaggio");
  assert.deepEqual(single.sent(), [{ chat_id: "44", text: "Un solo\n\nmessaggio" }]);
});

test("mandatory splitting preserves long Unicode data and never sends empty messages", async () => {
  const text = "🍎".repeat(4_096) + "🙌".repeat(4_096) + "à";
  const result = await Array.fromAsync(replyBubbles(text, 1));
  assert.deepEqual(result.map((s) => [...s].length), [4_096, 4_096, 1]);
  assert.equal(result.join(""), text);
});

test("concurrent replies stay together and a failed send does not poison the queue", async () => {
  const { adapter, sent } = bot({}, { sendMessage({ text }) {
    if (text === "fallisce") throw new Error("ambiguous network error");
  } });
  async function* stream() { yield "Prima\n\n"; await wait(10); yield "Seconda"; }
  const status = await Promise.allSettled([
    adapter.write(stream()), adapter.write("fallisce"), adapter.write("Altra\n\nrisposta"),
  ]);
  assert.deepEqual(status.map((r) => r.status), ["fulfilled", "rejected", "fulfilled"]);
  assert.deepEqual(sent().map((m) => m.text), ["Prima", "Seconda", "fallisce", "Altra", "risposta"]);
});

test("pacing and explicit Telegram flood control apply to the rejected bubble only", async () => {
  let rejected = false;
  const { adapter, calls, sent } = bot({ bubbleDelayMs: 22 }, { sendMessage({ text }) {
    if (text === "Due" && !rejected) {
      rejected = true;
      return Response.json({ ok: false, error_code: 429, parameters: { retry_after: 0.04 } }, { status: 429 });
    }
  } });
  await adapter.write("Uno\n\nDue");
  assert.deepEqual(sent().map((m) => m.text), ["Uno", "Due", "Due"]);
  assert.ok(calls[1].at - calls[0].at >= 19);
  assert.ok(calls[2].at - calls[1].at >= 35);
});

test("text bursts span polls, duplicates are ignored and unrelated senders, commands and replies are boundaries", async () => {
  const { adapter, errors, polls } = scripted([
    [update(1, "ciao"), update(2, "cerca un treno")],
    [update(2, "duplicate"), update(3, "per Roma"), update(4, "alle 7", { from: { id: 45 } }),
     update(5, "/start"), update(6, "qui", { reply_to_message: update(101, "cosa?").message }),
     update(7, "avanti"), update(8, "altra chat", { chat: { id: 46 } }),
     update(9, "dopo", { date: 1_700_000_100 })],
  ]);
  const inputs = [];
  await adapter.start((message) => { inputs.push(message); });
  assert.deepEqual(errors, []);
  assert.deepEqual(polls().map(({ offset }) => offset), [0, 3, 10]);
  assert.deepEqual(inputs.map(({ text }) => text.split("\n").at(-1)), ["per Roma", "alle 7", "/start", "qui", "avanti", "dopo"]);
  assert.equal(inputs[0].text, "ciao\ncerca un treno\nper Roma");
  assert.deepEqual(inputs[0].metadata.messageIds, [1, 2, 3]);
  assert.equal(inputs[1].userId, "45");
  assert.equal(inputs[3].metadata.replyToMessageId, 101);
});

test("the debounce timer flushes a burst during an outstanding long poll", { timeout: 2_000 }, async () => {
  let count = 0;
  const { adapter, errors } = bot({ inputDebounceMs: 45 }, {
    getUpdates() {
      count++;
      if (count < 3) return [update(count, "pezzo " + count)];
    },
  });
  const messages = [];
  await adapter.start(async (message) => {
    messages.push(message.text);
    await adapter.stop();
  });
  assert.deepEqual(errors, []);
  assert.equal(count, 3);
  assert.deepEqual(messages, ["pezzo 1\npezzo 2"]);
});

test("polling reads new arrivals during a blocked turn, then drains FIFO across /new", { timeout: 2_000 }, async () => {
  const started = Promise.withResolvers();
  const polled = Promise.withResolvers();
  let i = 0;
  const { adapter, sent, errors } = bot({ inputDebounceMs: 0 }, {
    async getUpdates() {
      switch (i++) {
        case 0: return [update(1, "primo")];
        case 1:
          await started.promise;
          return [update(2, "secondo"), update(3, "/new"), update(4, "terzo")];
        default: polled.resolve(); await adapter.stop(); return [];
      }
    },
  });
  const events = [];
  const sessions = [];
  await adapter.start(async (message) => {
    events.push("start " + message.text);
    sessions.push(message.sessionId);
    started.resolve();
    await polled.promise;
    await adapter.write(message.text);
    events.push("end " + message.text);
  });
  assert.deepEqual(errors, []);
  assert.deepEqual(events, ["start primo", "end primo", "start secondo", "end secondo", "start terzo", "end terzo"]);
  assert.deepEqual(sent().map(({ text }) => text), ["primo", "secondo", "Started a new conversation.", "terzo"]);
  assert.equal(sessions[0], sessions[1]);
  assert.notEqual(sessions[1], sessions[2]);
});

test("topic replies, typing and session rotation stay in the originating thread", async () => {
  const topic = (message_thread_id) => ({ is_topic_message: true, message_thread_id });
  const { adapter, sent, calls, errors } = scripted([[
    update(1, "uno", topic(10)), update(2, "due", topic(20)), update(3, "/new", topic(10)),
    update(4, "tre", topic(20)), update(5, "quattro", topic(10)),
  ]]);
  const sessions = [];
  await adapter.start(async (message) => {
    sessions.push(message.sessionId);
    await adapter.write(message.text + "\n\nfine");
  });
  assert.deepEqual(errors, []);
  assert.deepEqual(sent().map((m) => m.message_thread_id), [10, 10, 20, 20, 10, 20, 20, 10, 10]);
  assert.deepEqual(calls.filter(({method}) => method === "sendChatAction").map(({body}) => body.message_thread_id), [10, 10, 20, 20, 20, 20, 10, 10]);
  assert.equal(sessions[1], sessions[2]);
  assert.notEqual(sessions[0], sessions[1]);
  assert.notEqual(sessions[0], sessions[3]);
});

test("SQLite restores waiting messages and the cursor after restart without replaying a claimed turn", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "plaios-inbox-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const databasePath = join(dir, "test.sqlite");
  const before = new SQLiteDatabaseProvider({ databasePath });
  const inbox = new TelegramInbox("44", "111:44", 0, before.scope("telegram"));
  await inbox.open();
  await inbox.accept([update(1, "started"), update(2, "still waiting"), update(3, "ignored", { chat: { id: 99 } })]);
  assert.equal((await inbox.next())[0].text, "started");
  await before.close();

  const after = new SQLiteDatabaseProvider({ databasePath });
  t.after(() => after.close());
  const db = after.scope("telegram");
  const { adapter, errors, polls, sent } = scripted([[update(2, "redelivery"), update(4, "next")]], {
    database: db, inputDebounceMs: 0,
  });
  await adapter.start(({ text }) => adapter.write(text + "\n\nOK"));
  assert.deepEqual(errors, []);
  assert.equal(polls()[0].offset, 4);
  assert.deepEqual(sent().map((m) => m.text), ["still waiting", "OK", "next", "OK"]);
  assert.deepEqual((await db.get("inbox", "111:44")).pending, []);
  assert.equal((await db.get("messages", {})).length, 4);
  assert.doesNotMatch(JSON.stringify(adapter.microfrontendData()), /dummy|waiting messages|still waiting/);
});

test("bounds the queue and groups at most ten consecutive messages without losing the overflow", async () => {
  const inbox = new TelegramInbox("44", "111:44", 1_500);
  await inbox.open();
  const batch = Array.from({ length: 102 }, (_, index) => update(index + 1, "ciao"));
  await inbox.accept(batch);
  assert.equal(inbox.waiting, 100);
  assert.equal(inbox.offset, 101);
  assert.equal((await inbox.next()).length, 10);
  await inbox.accept(batch.slice(100));
  inbox.close();
  let count = 10;
  for (let group; (group = await inbox.next());) count += group.length;
  assert.equal(count, 102);
  assert.equal(inbox.offset, 103);
});

test("getUpdates respects retry_after and stop interrupts the cooldown", { timeout: 2_000 }, async () => {
  let i = 0;
  const { adapter, calls, errors } = bot({}, {
    getUpdates() {
      const retry_after = i++ === 0 ? 0.05 : 60;
      return Response.json({ ok: false, error_code: 429, parameters: { retry_after } }, { status: 429 });
    },
  });
  const listening = adapter.start(() => assert.fail());
  while (errors.length < 2) await wait(10);
  await adapter.stop();
  await listening;
  assert.equal(calls.length, 2);
  assert.ok(calls[1].at - calls[0].at >= 45);
  assert.equal(errors[1].retryMs, 60_000);
});

test("an agent tool may send one silent update within the live stream, before the final reply", { timeout: 2_000 }, async () => {
  const { adapter, sent, errors } = scripted([[update(1, "tienimi aggiornato")]]);
  const discovery = new InMemoryCapabilityDiscovery();
  await discovery.register(adapter);
  const outcomes = [];
  const model = {
    async processWithFunctions(_input, functions, { instructions, onReasoning }) {
      async function* stream() {
        onReasoning?.("private");
        const tool = functions.find((fn) => fn.name === "send_telegram_update");
        outcomes.push(await tool.execute({ text: "Ho verificato due fonti." }, { callId: "first" }));
        outcomes.push(await tool.execute({ text: "ripetizione" }, { callId: "second" }));
        yield "Risultato 1.\n\n";
        yield "Risultato 2.";
      }
      assert.match(instructions, /blank line/i);
      return { type: "stream", stream: stream() };
    },
  };
  const loop = new DefaultAgentLoop({ model, capabilityDiscovery: discovery });
  await adapter.start(async (message) => {
    const response = await loop.run({
      ...message, metadata: { ...message.metadata, instructions: adapter.instructions },
    }, { capabilityIds: [adapter.manifest.id], stream: true });
    await adapter.write(response.stream);
  });
  assert.deepEqual(errors, []);
  assert.deepEqual(outcomes.map((item) => item.success), [true, false]);
  assert.deepEqual(sent(), [
    { chat_id: "44", text: "Ho verificato due fonti.", disable_notification: true },
    { chat_id: "44", text: "Risultato 1." },
    { chat_id: "44", text: "Risultato 2.", disable_notification: true },
  ]);
});

test("progress cannot target a guest, another turn, or another channel", async () => {
  const { adapter, sent, errors } = scripted([[update(1, "ciao")]]);
  const denied = [];
  let context;
  await adapter.start(async (message) => {
    context = { sessionId: message.sessionId, userId: message.userId, metadata: { channel: "telegram", inputMessageId: message.id } };
    for (const patch of [{ guest: true }, { channel: "web" }, { inputMessageId: "other" }]) {
      denied.push(await adapter.execute({ text: "test" }, { ...context, metadata: { ...context.metadata, ...patch } }));
    }
    denied.push(await adapter.execute({ text: "test" }, { ...context, userId: "other" }));
    denied.push(await adapter.execute({ text: "A".repeat(501) }, context));
  });
  denied.push(await adapter.execute({ text: "test" }, context));
  assert.deepEqual(errors, []);
  assert.equal(denied.length, 6);
  assert.ok(denied.every((r) => !r.success));
  assert.deepEqual(sent(), []);
});

test("long prose without blank lines splits at complete sentences, preserving every word", async () => {
  const part = "Questo è un periodo abbastanza lungo. ".repeat(27).trim();
  const whole = [part, part].join(" ");
  const pieces = await Array.fromAsync(replyBubbles(whole, 3));
  assert.equal(pieces.length, 3);
  assert.ok(pieces.every((text) => text.endsWith(".")));
  assert.equal(pieces.join(" "), whole);
  const bullet = "- " + whole;
  assert.deepEqual(await Array.fromAsync(replyBubbles(bullet, 3)), [bullet]);
});

test("quoting the second bubble recalls its text and original session", async () => {
  const { adapter, errors } = scripted([[
    update(1, "ciao"),
    update(2, "ripetilo", { reply_to_message: { message_id: 502, date: 1_700_000_100, chat: { id: 44 } } }),
  ]]);
  const inputs = [];
  await adapter.start(async (message) => {
    inputs.push(message);
    if (inputs.length === 1) await adapter.write("Prima idea.\n\nSeconda idea.");
  });
  assert.deepEqual(errors, []);
  assert.equal(inputs[1].metadata.replyToRole, "assistant");
  assert.equal(inputs[1].metadata.replyToSessionId, inputs[0].sessionId);
  assert.match(inputs[1].text, /Seconda idea/);
  assert.doesNotMatch(inputs[1].text, /Prima idea/);
});

test("a broken stream reports the interruption without echoing provider internals or dropping the next turn", async () => {
  const { adapter, sent, errors } = scripted([[update(1, "A"), update(2, "B")]], { inputDebounceMs: 0 });
  async function* partial() {
    yield "Una prima parte.\n\n";
    throw new Error("private provider error");
  }
  await adapter.start((message) => adapter.write(message.text === "A" ? partial() : "Fatto."));
  assert.equal(errors.length, 1);
  assert.match(errors[0].message, /private provider error/);
  assert.equal(sent().length, 3);
  assert.equal(sent()[0].text, "Una prima parte.");
  assert.match(sent()[1].text, /interrupted/);
  assert.equal(sent()[2].text, "Fatto.");
  assert.doesNotMatch(JSON.stringify(sent()), /private provider error/);
});

test("queued messages sort after the preceding answer while retaining Telegram send time", async () => {
  const { adapter, errors } = scripted([[update(1, "prima"), update(2, "dopo")]], { inputDebounceMs: 0 });
  const messages = [];
  let previousAnswer;
  await adapter.start(async (message) => {
    messages.push(message);
    await adapter.write("ok");
    if (messages.length === 1) previousAnswer = Date.now();
  });
  assert.deepEqual(errors, []);
  assert.ok(messages[1].createdAt.getTime() > previousAnswer);
  assert.equal(messages[1].metadata.telegramSentAt, "2023-11-14T22:13:20.000Z");
});

test("one turn using multiple writes has only one audible message", async () => {
  const { adapter, errors, sent } = scripted([[update(1, "ciao")]]);
  await adapter.start(async () => {
    await adapter.write("Prima parte.");
    await adapter.write("Seconda parte.");
  });
  assert.deepEqual(errors, []);
  assert.deepEqual(sent().map((m) => m.disable_notification), [undefined, true]);
});
