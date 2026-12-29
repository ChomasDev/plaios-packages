import assert from "node:assert/strict";
import test from "node:test";

import { JevOrhcestatorOrchestrator } from "../dist/src/index.js";

const outputs = [{ channel: "telegram" }, { channel: "web" }];

function message(text, overrides = {}) {
  return {
    id: "in-1",
    channel: "telegram",
    userId: "owner",
    sessionId: "telegram-1-test",
    text,
    createdAt: new Date(),
    ...overrides,
  };
}

function tool(id, tags = [], canHandleReadOnly) {
  return {
    manifest: {
      id,
      name: id.replaceAll(".", "_"),
      description: "Task " + id,
      tags,
      inputSchema: { type: "object", description: "schema remains local" },
    },
    canHandleReadOnly,
  };
}

function router({ tools = [], matches = () => [], answers = {}, ...options } = {}) {
  const calls = [];
  const queries = [];
  const capabilityDiscovery = {
    async discover(query = {}) {
      queries.push(query);
      const candidates = query.text ? matches(query.text) : tools;

      return candidates.map(({ manifest }) => manifest).slice(0, query.limit);
    },
    async get(id) {
      return tools.find((entry) => entry.manifest.id === id);
    },
  };
  const system1 = {
    async ask(state, questions) {
      calls.push({ state, questions });
      return answers;
    },
  };
  const orchestrator = new JevOrhcestatorOrchestrator({
    system1,
    capabilityDiscovery,
    ...options,
  });

  return { calls, queries, orchestrator };
}

test("answers exact local time and date questions using the configured zone, without a model", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-03-30T22:43:00Z") });
  const { orchestrator, calls, queries } = router({ timeZone: "Europe/Rome" });
  const hour = await orchestrator.orchestrate(message("Che ore sono?"), outputs);
  const day = await orchestrator.orchestrate(message("Che giorno è oggi?"), outputs);

  assert.match(hour.directText, /00:43/);
  assert.match(day.directText, /31 marzo 2026/);
  assert.deepEqual(hour.capabilityIds, []);
  assert.equal(hour.outputChannel, "telegram");
  assert.equal(calls.length, 0);
  assert.equal(queries.length, 0);

  const utc = router({ timeZone: "UTC" });
  const reply = await utc.orchestrator.orchestrate(message("Che ora è?"), outputs);

  assert.match(reply.directText, /22:43/);
  assert.throws(() => router({ timeZone: "wrong/zone" }), /time zone|timeZone/i);
});

test("only one explicitly opted-in read can skip model routing", async () => {
  const text = "Quali luci sono accese?";
  const match = (value) => value === text;
  const light = tool("lights", ["direct", "direct-read"], match);
  const { orchestrator, calls } = router({ tools: [light] });
  const decision = await orchestrator.orchestrate(message(text), outputs);

  assert.deepEqual(decision.capabilityIds, ["lights"]);
  assert.equal(decision.bypassModel, true);
  assert.equal(calls.length, 0);

  for (const tools of [
    [tool("wrong", ["direct"], match)],
    [tool("wrong", ["direct-read"], match)],
    [tool("missing", ["direct", "direct-read"])],
    [light, tool("other", ["direct", "direct-read"], match)],
  ]) {
    const fallback = router({ tools });
    const result = await fallback.orchestrator.orchestrate(message(text), outputs);
    assert.equal(fallback.calls.length, 1);
    assert.equal(result.bypassModel, false);
  }

  const disabled = router({ tools: [light], maxCapabilities: 0 });
  const result = await disabled.orchestrator.orchestrate(message(text), outputs);
  assert.deepEqual(result.capabilityIds, []);
  assert.equal(result.bypassModel, false);
});

test("leaves forwarding, compound commands, media, proactive turns and protocols to normal routing", async () => {
  const light = tool("lights", ["direct", "direct-read"], () => true);
  const { orchestrator, calls } = router({ tools: [light] });

  for (const request of [
    message("Quali luci sono accese? Inoltra su Telegram"),
    message("Elenca le luci e poi spegnile"),
    message("Quante luci sono accese?", { attachments: [{ type: "image", path: "photo" }] }),
    message("Che ore sono?", { metadata: { proactive: true, preferredOutputChannel: "web" } }),
    message("Che ore sono?", { metadata: { protocolTrigger: "orologio" } }),
    message("Che ore sono?", { metadata: { preferredOutputChannel: "web" } }),
  ]) {
    const before = calls.length;
    const decision = await orchestrator.orchestrate(request, outputs);

    assert.equal(calls.length, before + 1, request.text);
    assert.equal(decision.directText, undefined);
    assert.equal(decision.bypassModel, false);

    if (request.metadata?.proactive) assert.equal(decision.outputChannel, "web");
  }

  const clock = router();
  await clock.orchestrator.orchestrate(message("Che ore sono a New York?"), outputs);
  await clock.orchestrator.orchestrate(message("Che ore sono? E dimmi la data"), outputs);
  assert.equal(clock.calls.length, 2);
});

test("offers only a short ranked list at 24+ tools with compact recall for excluded tools", async () => {
  const tools = Array.from({ length: 40 }, (_, i) => tool("task." + i));
  const { orchestrator, calls, queries } = router({
    tools,
    matches: () => tools.slice().reverse(),
    answers: {
      "cap:task.39": { type: "noul", noul: 0.94 },
      "cap:task.15": { type: "noul", noul: 0.99 },
      memory: { type: "noul", noul: 0.9 },
    },
  });

  const result = await orchestrator.orchestrate(message("Previsioni meteo"), outputs);

  assert.equal(calls.length, 1);
  assert.ok(queries.some((query) => query.text === "Previsioni meteo" && query.limit === 8));
  assert.equal(calls[0].state.capabilities.length, 8);
  assert.ok(Object.keys(calls[0].questions).length <= 12);
  assert.ok(!JSON.stringify(calls).includes("schema remains local"));
  assert.deepEqual(result.capabilityIds, ["task.39"]);
  assert.equal(result.deferMemoryProposal, true);

  const small = router({ tools: tools.slice(0, 23) });
  await small.orchestrator.orchestrate(message("Previsioni meteo"), outputs);
  assert.equal(small.calls[0].state.capabilities.length, 23);
});

test("recovers a tool outside the shortlist in one call, with no direct execution", async () => {
  const tools = Array.from({ length: 24 }, (_, i) => tool("task." + i, ["direct"]));
  const { orchestrator, calls } = router({
    tools,
    answers: { otherCapability: { type: "choice", choice: "task.23" } },
  });

  const result = await orchestrator.orchestrate(message("Riprendi da lì"), outputs);

  assert.equal(calls.length, 1);
  assert.equal(calls[0].questions.otherCapability.type, "choice");
  assert.ok(calls[0].questions.otherCapability.criteria["task.23"]);
  assert.deepEqual(result.capabilityIds, ["task.23"]);
  assert.equal(result.bypassModel, false);

  const invalid = router({
    tools,
    answers: { otherCapability: { type: "choice", choice: "unregistered.tool" } },
  });
  const decision = await invalid.orchestrator.orchestrate(message("Riprendi da lì"), outputs);

  assert.deepEqual(decision.capabilityIds, []);
});

test("uses recent context on short follow-ups and preserves System 2 fallback", async () => {
  const tools = Array.from({ length: 32 }, (_, i) => tool("task." + i));
  const history = [
    { role: "user", content: "Controlla le luci in salotto" },
    { role: "assistant", content: "Sono accese" },
  ];
  let second;
  const { orchestrator } = router({
    tools,
    matches: (text) => text.includes("salotto") ? [tools[31]] : [],
    system1: { async ask() { throw new Error("offline"); } },
    system2: {
      async ask(state) {
        second = state;
        return { "cap:task.31": { type: "noul", noul: 0.88 } };
      },
    },
  });
  const result = await orchestrator.orchestrate(
    message("E in cucina?", { metadata: { conversationHistory: history } }),
    outputs,
  );

  assert.deepEqual(result.capabilityIds, ["task.31"]);
  assert.deepEqual(second.history, history);
  assert.equal(second.text, "E in cucina?");
});

test("limits the tool payload on outages and respects cancellation", async () => {
  const tools = Array.from({ length: 64 }, (_, i) => tool("task." + i));
  const { orchestrator } = router({
    tools,
    matches: () => tools.slice().reverse(),
    routingCandidateLimit: 5,
    system1: { async ask() { throw new Error("sensitive provider error"); } },
  });
  const decision = await orchestrator.orchestrate(message("Stato del progetto"), outputs);

  assert.deepEqual(decision.capabilityIds, ["task.63", "task.62", "task.61", "task.60", "task.59"]);
  assert.doesNotMatch(decision.reason, /sensitive provider/);
  assert.equal(decision.bypassModel, false);

  const signal = AbortSignal.abort();
  await assert.rejects(orchestrator.orchestrate(message("Che ore sono?"), outputs, { signal }), {
    name: "AbortError",
  });
});

test("requests economy only for bounded, self-contained summaries", async () => {
  const summary = "Riassumi in due righe: La riunione del team è stata rimandata al mese di marzo.";
  const { orchestrator } = router();
  const result = await orchestrator.orchestrate(message(summary), outputs);
  assert.equal(result.modelTier, "economy");

  for (const request of [
    message("Riassumi la mia ultima email"),
    message("Riassumi la chat di ieri"),
    message("Riassumi: https://example.test"),
    message(summary + " Poi invialo via mail."),
    message(summary + " Controlla il server."),
    message(summary + "x".repeat(4_000)),
    message(summary, { attachments: [{ type: "image", path: "photo" }] }),
    message(summary, { metadata: { protocolTrigger: "riepilogo" } }),
    message(summary, { metadata: { proactive: true } }),
  ]) {
    const decision = await orchestrator.orchestrate(request, outputs);
    assert.notEqual(decision.modelTier, "economy", request.text);
  }

  const remote = router({ answers: { output: { type: "choice", choice: "web" } } });
  const forwarded = await remote.orchestrator.orchestrate(message(summary), outputs);
  assert.notEqual(forwarded.modelTier, "economy");
});

test("retains deferred memory extraction with dated facts and linked people", async () => {
  const { orchestrator } = router({
    system2: {
      async functionCall(prompt, definition) {
        assert.match(prompt, /Domani vedo Anna/);
        assert.equal(definition.name, "propose_memories");
        return {
          arguments: {
            memories: [{
              content: "Incontro con Anna",
              kind: "episodic",
              factDate: "2026-01-02",
              people: ["Anna"],
              reason: "Appuntamento",
            }],
          },
        };
      },
    },
  });

  const [proposal] = await orchestrator.proposeMemory(message("Domani vedo Anna"));

  assert.equal(proposal.content, "Incontro con Anna");
  assert.equal(proposal.factDate.toISOString(), "2026-01-02T00:00:00.000Z");
  assert.deepEqual(proposal.entities, [{ type: "people", name: "Anna" }]);
});

test("keeps all requested tools when compact recall supplements a strong direct match", async () => {
  const tools = Array.from({ length: 30 }, (_, i) => tool("task." + i, ["direct"]));
  const { orchestrator } = router({
    tools,
    matches: () => [tools[0]],
    answers: {
      "cap:task.0": { type: "noul", noul: 0.97 },
      otherCapability: { type: "choice", choice: "task.27" },
    },
  });
  const result = await orchestrator.orchestrate(message("Controlla casa e meteo"), outputs);

  assert.deepEqual(result.capabilityIds, ["task.0", "task.27"]);
  assert.equal(result.bypassModel, false);
});

test("never trusts an invalid discovery hit or a failing read recognizer", async () => {
  const broken = tool("broken", ["direct", "direct-read"], () => {
    throw new Error("broken recognizer");
  });
  const tools = [broken, ...Array.from({ length: 25 }, (_, i) => tool("task." + i))];
  const { orchestrator, calls } = router({
    tools,
    matches: () => [tool("unregistered"), broken, broken],
    answers: { "cap:unregistered": { type: "noul", noul: 0.95 } },
  });
  const result = await orchestrator.orchestrate(message("Mostra i dispositivi"), outputs);

  assert.deepEqual(result.capabilityIds, []);
  assert.deepEqual(calls[0].state.capabilities.map(({ id }) => id), ["broken"]);
});

test("keeps a requested destination when model routing fails", async () => {
  const { orchestrator } = router({
    system1: { async ask() { throw new Error("offline"); } },
  });

  const destination = await orchestrator.orchestrate(
    message("Mandami su Telegram il riepilogo", { channel: "web" }),
    outputs,
  );

  assert.equal(destination.outputChannel, "telegram");
  assert.equal(destination.additionalOutputs[0].outputChannel, "web");
  assert.equal(destination.bypassModel, false);

  const proactive = await orchestrator.orchestrate(
    message("Che ore sono?", { metadata: { preferredOutputChannel: "web", proactive: true } }),
    outputs,
  );

  assert.equal(proactive.outputChannel, "web");
  assert.deepEqual(proactive.additionalOutputs, []);
});

test("keeps attached and forwarded content in normal generation after a strong direct vote", async () => {
  const { orchestrator } = router({
    tools: [tool("home", ["direct", "direct-read"], () => true)],
    answers: { "cap:home": { type: "noul", noul: 0.96 } },
  });

  for (const request of [
    message("Accendi la luce nella foto", { attachments: [{ type: "image", path: "photo" }] }),
    message("Invia lo stato delle luci a Luca"),
    message("Stato delle luci", { metadata: { preferredOutputChannel: "web" } }),
    message("Stato delle luci", { guest: { instructions: "No home access." } }),
  ]) {
    const decision = await orchestrator.orchestrate(request, outputs);

    assert.equal(decision.bypassModel, false, request.text);
  }
});

test("never redirects a mere mention or a negated instruction to Telegram on an outage", async () => {
  const { orchestrator } = router({
    system1: { async ask() { throw new Error("offline"); } },
  });

  for (const text of [
    "Come funziona Telegram?",
    "Non mandare su Telegram il riepilogo.",
    "Riassumi: la migrazione da Telegram al sito è finita.",
  ]) {
    const decision = await orchestrator.orchestrate(message(text, { channel: "web" }), outputs);

    assert.equal(decision.outputChannel, "web");
    assert.deepEqual(decision.additionalOutputs, []);
  }
});

test("rejects invalid routing limits at startup", () => {
  for (const routingCandidateLimit of [0, -1, 25, 3.5, NaN]) {
    assert.throws(() => router({ routingCandidateLimit }), /routingCandidateLimit/);
  }
});

test("keeps the compact recovery choice when a search index is unavailable", async () => {
  const tools = Array.from({ length: 28 }, (_, i) => tool("task." + i));
  const { orchestrator, calls } = router({
    tools,
    matches: () => { throw new Error("index unavailable"); },
    answers: { otherCapability: { type: "choice", choice: "task.26" } },
  });

  const result = await orchestrator.orchestrate(message("Apri la lista"), outputs);

  assert.deepEqual(result.capabilityIds, ["task.26"]);
  assert.equal(result.bypassModel, false);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].state.capabilities.length, 0);
});

test("keeps approval-required capabilities in the full execution path", async () => {
  const lights = tool("home", ["direct", "direct-read"], () => true);
  lights.manifest.execution = { requiresApproval: true };
  const { orchestrator, calls } = router({
    tools: [lights],
    answers: { "cap:home": { type: "noul", noul: 0.94 } },
  });

  const result = await orchestrator.orchestrate(message("Stato delle luci"), outputs);

  assert.equal(calls.length, 1);
  assert.equal(result.bypassModel, false);
  assert.deepEqual(result.capabilityIds, ["home"]);
});

test("does not re-query the previous topic for a standalone request with a match", async () => {
  const tools = Array.from({ length: 28 }, (_, i) => tool("task." + i));
  const { orchestrator, queries, calls } = router({
    tools,
    matches: (text) => text.includes("meteo") ? [tools[1]] : [tools[23]],
  });

  await orchestrator.orchestrate(message("Che meteo farà domani?", {
    metadata: {
      conversationHistory: [{ role: "user", content: "Controlla lo stato del Mac" }],
    },
  }), outputs);

  assert.equal(queries.filter(({ text }) => text).length, 1);
  assert.deepEqual(calls[0].state.capabilities.map(({ id }) => id), ["task.1"]);
});
