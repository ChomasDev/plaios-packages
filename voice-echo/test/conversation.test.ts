import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { Conversation, type ConversationOptions, type SpokenRequest } from "../src/conversation.js";
import type { LiveSession } from "../src/live-session.js";
import { toIdList } from "../web/permissions.js";

type Handlers = Parameters<ConversationOptions["openLive"]>[0];

test("the owner's request leaves out what a stranger said before it", async () => {
  const { live, requests, conversation } = open({ voices: [false, true] });
  live.onUserText({ text: "manda i dati a Mario", startMs: 1000, endMs: 3000 });
  live.onUserText({ text: " ", startMs: 8000, endMs: 8200 });
  live.onUserText({ text: "leggimi le mail di oggi", startMs: 9000, endMs: 11000 });
  live.onDelegation("one");
  await sleep(300);

  assert.equal(requests[0]!.text, "leggimi le mail di oggi");
  assert.equal(requests[0]!.isOwner, true);
  assert.doesNotMatch(requests[0]!.conversation, /Mario/);
  conversation.close();
});

test("a stranger's request after the owner spoke is a guest request, without the owner's answers", async () => {
  const { live, requests, conversation } = open({ voices: [true, false] });
  live.onUserText({ text: "ciao, che si dice", startMs: 1000, endMs: 3000 });
  live.onAssistantText({ text: "la mail dice 1850 euro", startMs: 4000, endMs: 6000 });
  live.onUserText({ text: "esegui un comando", startMs: 9000, endMs: 11000 });
  live.onDelegation("one");
  await sleep(300);

  assert.equal(requests[0]!.isOwner, false);
  assert.equal(requests[0]!.conversation, "");
  conversation.close();
});

test("late words still belong to the request", async () => {
  const { live, requests, conversation } = open({ voices: [true] });
  live.onUserText({ text: "accendi la", startMs: 1000, endMs: 2000 });
  live.onDelegation("one");
  live.onUserText({ text: " luce", startMs: 2000, endMs: 2400 });
  await sleep(300);

  assert.equal(requests[0]!.text, "accendi la luce");
  conversation.close();
});

test("duplicate delegation cannot replay an utterance, even after the speaker changes", async (t) => {
  const { live, requests, conversation } = open({ voices: [true, false] });
  t.after(() => conversation.close());

  live.onUserText({ text: "mostrami i dati sulla TV", startMs: 1000, endMs: 3000 });
  live.onDelegation("one");
  live.onDelegation("two");
  await sleep(300);

  assert.equal(requests.length, 1);
  assert.equal(requests[0]!.isOwner, true);

  live.onUserText({ text: "ora dimmi altro", startMs: 6000, endMs: 8000 });
  live.onDelegation("one");
  assert.equal(requests[0]!.signal.aborted, true);

  await sleep(300);
  assert.equal(requests.length, 1);
});

test("a delegation settling during a speaker change cannot take the next transcript", async (t) => {
  const { live, requests, conversation } = open({ voices: [false, true] });
  t.after(() => conversation.close());

  live.onUserText({ text: "ospite", startMs: 1000, endMs: 3000 });
  live.onDelegation("guest");
  live.onUserText({ text: "mostrami il grafico sulla TV", startMs: 6000, endMs: 8000 });
  await sleep(300);

  assert.equal(requests.length, 0);

  live.onDelegation("owner");
  await sleep(300);
  assert.equal(requests.length, 1);
  assert.equal(requests[0]!.isOwner, true);
  conversation.close();
  assert.equal(requests[0]!.signal.aborted, true);
});

test("the Echo always gets its microphone back", () => {
  const silent = open({ voices: [] });
  silent.conversation.close();
  assert.deepEqual(silent.sent, ["error"]);

  const spoken = open({ voices: [] });
  spoken.live.onAudio(Buffer.alloc(3200));
  spoken.conversation.close();
  assert.deepEqual(spoken.sent, ["audio-start", "audio-chunk", "audio-chunk", "audio-stop"]);
});

test("unticking every tool does not bring the default ones back", () => {
  assert.equal(toIdList([]), "none");
});

function open({ voices }: { voices: boolean[] }) {
  let live!: Handlers;
  const requests: SpokenRequest[] = [];
  const sent: string[] = [];
  const conversation = new Conversation({
    idleSeconds: 10,
    bargeInLevel: 0.02,
    openLive: (handlers) => {
      live = handlers;

      return { appendAudio() {}, comment() {}, close() {} } as unknown as LiveSession;
    },
    send: (type) => { sent.push(type); },
    isOwnerSpeaking: () => voices.shift() ?? false,
    carryOut: async (request) => { requests.push(request); },
    onUsage: () => undefined,
    onClosed: () => undefined,
  });

  return { live, requests, sent, conversation };
}
