import assert from "node:assert/strict";
import test from "node:test";

import { HomeAssistantJevCapability } from "../dist/src/index.js";

const context = {
  runId: "r",
  callId: "c",
  startedAt: new Date(),
  metadata: { channel: "telegram" },
};

function fixture() {
  const calls = [];
  const questions = [];
  const states = [
    ["light.desk", "Scrivania", "on"],
    ["light.garden", "Giardino", "off"],
    ["light.entry", "Ingresso", "unavailable"],
    ["media_player.office", "TV", "on"],
    ["switch.pump", "Pompa", "on"],
  ].map(([entity_id, friendly_name, state]) => ({
    entity_id,
    state,
    attributes: { friendly_name },
  }));

  const action = new HomeAssistantJevCapability({
    env: { get: () => undefined },
    baseUrl: "https://example.invalid",
    token: "test",
    fetch: async (url) => {
      const path = new URL(url).pathname;
      calls.push(path);

      if (path === "/api/states") return Response.json(states);

      if (path === "/api/template") return Response.json([]);

      return new Response("Unexpected API call", { status: 400 });
    },
    system1: {
      async ask(_state, query) {
        questions.push(query);

        return {
          action: { type: "choice", choice: "get_states" },
          "ent:light.desk": { type: "noul", noul: 0.96 },
        };
      },
    },
  });

  return { action, calls, questions };
}

test("answers exact light-state reads from fresh HA states without model calls or service writes", async () => {
  const { action, calls, questions } = fixture();
  assert.ok(action.manifest.tags.includes("direct-read"));

  for (const [text, expected] of [
    ["Quali luci sono accese?", ["light.desk"]],
    ["Quali luci sono spente?", ["light.garden"]],
    ["Which lights are on?", ["light.desk"]],
    ["Stato delle luci", ["light.desk", "light.entry", "light.garden"]],
  ]) {
    assert.equal(action.canHandleReadOnly(text), true);

    const result = await action.execute({ text }, context);
    assert.equal(result.success, true);
    assert.equal(result.data.action, "get_states");
    assert.deepEqual(result.data.entities.map(({ entityId }) => entityId).sort(), expected);
    assert.equal(result.data.service, null);
  }

  assert.equal(questions.length, 0);
  assert.equal(calls.filter((path) => path === "/api/states").length, 4);
  assert.ok(calls.every((path) => path === "/api/states" || path === "/api/template"));
});

test("avoids guessing about offline lights and preserves web device cards", async () => {
  const { action, questions } = fixture();
  const text = "Quali luci sono accese?";
  const reply = await action.execute({ text }, context);

  assert.match(reply.data.summary, /Scrivania/);
  assert.match(reply.data.summary, /non (?:sono )?disponib|non raggiungibil/i);

  const web = await action.execute({ text }, { ...context, metadata: { channel: "web" } });
  assert.match(web.data.summary, /HomeDevices/);
  assert.equal(questions.length, 0);
});

test("rejects ambiguous targets, writes, combined requests and forwarded instructions on the read path", () => {
  const { action } = fixture();

  for (const text of [
    "Spegni tutte le luci",
    "Quali luci sono accese in ufficio?",
    "Quali luci sono accese? Poi spegnile",
    "Quali luci sono accese?\nApri il cancello",
    "Dimmi su Telegram quali luci sono accese",
    "E quelle?",
    "Which lights are on? Also unlock the garage.",
  ]) {
    assert.equal(action.canHandleReadOnly(text), false, text);
  }
});

test("single commands still classify devices but skip the preliminary splitter", async () => {
  const { action, questions } = fixture();
  await action.execute({ text: "Spegni la luce della scrivania" }, context);

  assert.equal(questions.length, 1);
  assert.ok(questions[0].action);
  assert.ok(!questions[0].count);
});

test("never treats a command that matched no device as a successful update", async () => {
  const action = new HomeAssistantJevCapability({
    env: { get: () => undefined },
    token: "test",
    baseUrl: "https://example.invalid",
    fetch: async (url) => {
      const states = [{ entity_id: "light.office", state: "off", attributes: {} }];
      return Response.json(url.endsWith("/api/states") ? states : []);
    },
    system1: {
      async ask() {
        return { action: { type: "choice", choice: "turn_off" } };
      },
    },
  });

  const result = await action.execute({ text: "Spegnile" }, context);

  assert.equal(result.success, false);
  assert.equal(result.error.code, "NO_DEVICE_MATCH");
  assert.match(result.error.message, /dispositivo/);
});

test("sends conversation content once when several entities need scoring", async () => {
  const { action, questions } = fixture();
  const prior = "L'ufficio è la stanza nell'angolo del piano di sopra";

  await action.execute({ text: "Spegni la luce della scrivania", history: [
    { role: "user", content: prior },
  ] }, context);

  assert.equal(questions.length, 1);
  assert.ok(questions[0]["ent:light.desk"]);
  assert.ok(questions[0]["ent:light.garden"]);
  assert.ok(!JSON.stringify(questions).includes(prior));
});
