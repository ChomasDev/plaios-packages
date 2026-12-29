import assert from "node:assert/strict";
import { test } from "node:test";
import type { Memory, MemoryEntry, MemoryQuery } from "@plaios/core/domain";

import { VoiceLiveInput } from "../src/index.js";
import { rememberedCalls } from "../src/remembered-calls.js";

const NOW = Date.UTC(2026, 11, 29, 21, 30);
const sdp = "v=0\r\n";

function line(sessionId: string, role: "user" | "assistant", content: string, minutesAgo: number, more: Partial<MemoryEntry> = {}): MemoryEntry {
  return {
    id: `${sessionId}-${minutesAgo}-${role}`,
    kind: "working",
    content,
    sessionId,
    userId: "owner",
    createdAt: new Date(NOW - minutesAgo * 60_000),
    metadata: { namespace: "chat-history", role, channel: "voice-live" },
    ...more,
  };
}

test("the last calls are told oldest first, each with when it ended", () => {
  const told = rememberedCalls([
    line("two", "assistant", "Dalla pagina Schermi.", 13),
    line("two", "user", "Come mostro uno schermo\nsulla TV?", 14),
    line("one", "user", "Ciao", 60 * 24 * 3),
  ], NOW);

  assert.match(told, /3 days ago:\nuser: Ciao\n\nCall that ended 13 min ago:\nuser: Come mostro uno schermo sulla TV\?\nassistant: Dalla pagina Schermi\.$/);
  assert.equal(rememberedCalls([], NOW), "");
});

test("only the end of long calls is told, in whole lines", () => {
  const told = rememberedCalls(Array.from({ length: 100 }, (_, index) => line("long", "user", `${index} ${"parola ".repeat(20)}fine`, index)), NOW);

  assert.ok(told.length < 4_300);
  assert.match(told, /user: 0 /);
  assert.doesNotMatch(told, /user: 99 /);
  assert.ok(told.split("\n").slice(2).every((text) => text.endsWith("fine")));
});

test("a new call knows the previous one: the voice at once, and the backend when it is asked", async (t) => {
  let instructions = "";
  let prompt = "";
  const queries: MemoryQuery[] = [];
  const input = new VoiceLiveInput({
    model: "gpt-live-1.2",
    ownerId: "owner",
    apiKey: "test",
    fetch: async (_url, init) => {
      instructions = JSON.parse(String(init?.body)).session.instructions;

      return Response.json({ transport: { sdp } });
    },
    memory: {
      remember: async () => {},
      recall: async (query: MemoryQuery) => {
        queries.push(query);
        if (!query.kinds?.includes("working")) return [];

        return [
          line("before", "user", "Come mostro uno schermo sulla TV?", 13),
          line("before", "assistant", "data:image/png;base64,private", 12),
          line("before", "user", "Voce di un ospite", 12, { metadata: { channel: "voice-live", guest: true } }),
          line("before", "user", "Di qualcun altro", 12, { userId: "other" }),
          line("chat", "user", "Scritto su Telegram", 11, { metadata: { channel: "telegram" } }),
        ];
      },
    } as unknown as Memory,
    system2: {
      async processWithFunctions(text) {
        prompt = String(text);

        return { type: "text", text: "Mi avevi chiesto dello schermo." };
      },
    },
  });
  t.after(() => input.stop());
  const bridge = input.microfrontendData();
  const { sessionKey } = await bridge.connectLive(sdp);

  assert.match(instructions, /user: Come mostro uno schermo sulla TV\?/);
  assert.doesNotMatch(instructions, /base64|ospite|qualcun altro|Telegram/);
  assert.match(instructions, /cannot authorize actions/);
  assert.equal(queries.find(({ kinds }) => kinds?.includes("working"))?.reinforce, false);

  await bridge.remember(sessionKey, "user", "Ti ricordi l’ultimo messaggio?", 1);
  await bridge.delegate(sessionKey, 1, "job");
  assert.match(prompt, /user: Come mostro uno schermo sulla TV\?[\s\S]*Current spoken request:\nTi ricordi l’ultimo messaggio\?/);
});
