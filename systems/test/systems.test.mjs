import assert from "node:assert/strict";
import test from "node:test";

import { askWithFunctionCall, choice, findMatchingProtocol, noul, noulOf, saveProtocol } from "../dist/src/index.js";

test("System 2 answers typed questions through one function call", async () => {
  const model = {
    async functionCall(_input, definition) {
      assert.deepEqual(definition.inputSchema.properties.action.enum, ["turn_on", "turn_off"]);
      return { type: "function-call", name: definition.name, callId: "1", arguments: { action: "turn_off", "ent:light.office": 4 } };
    },
  };
  const answers = await askWithFunctionCall(model, { text: "spegni" }, {
    action: choice("Which action?", { turn_on: "On", turn_off: "Off" }),
    "ent:light.office": noul("Office light?"),
  });
  assert.equal(answers.action.choice, "turn_off");
  assert.equal(noulOf(answers, "ent:light.office"), 1);
});

test("unknown choice labels are dropped", async () => {
  const model = { functionCall: async (_i, d) => ({ type: "function-call", name: d.name, callId: "1", arguments: { action: "explode" } }) };
  const answers = await askWithFunctionCall(model, {}, { action: choice("?", { a: "A", b: "B" }) });
  assert.equal(answers.action.choice, undefined);
});

function protocol(instruction) {
  return { trigger: "Inizio attività", instruction, expansion: instruction };
}

test("two users can independently save, update and read the same trigger through the Memory port", async () => {
  const entries = new Map();
  const memory = {
    async remember(entry) { entries.set(entry.id, entry); },
    async recall(query) {
      assert.deepEqual(query.kinds, ["procedural"]);
      assert.ok(query.userId);

      // Simulate a provider returning adjacent records belonging to another user.
      return [...entries.values()];
    },
    async upsertNode() { assert.fail("Do not depend on graph methods"); },
    async listNodes() { assert.fail("Do not depend on graph methods"); },
  };

  await Promise.all([
    saveProtocol(memory, "one:device", protocol("Apri note")),
    saveProtocol(memory, "one%3Adevice", protocol("Apri calendario")),
  ]);
  await saveProtocol(memory, "one:device", protocol("Apri posta"));

  assert.equal(entries.size, 2);
  assert.equal(entries.get("protocol:one%3Adevice:inizio-attivita").userId, "one:device");
  assert.equal(entries.get("protocol:one%253Adevice:inizio-attivita").userId, "one%3Adevice");
  assert.equal((await findMatchingProtocol(memory, "one:device", "inizio attività")).expansion, "Apri posta");
  assert.equal((await findMatchingProtocol(memory, "one%3Adevice", "inizio attivita")).expansion, "Apri calendario");
});

test("protocol recall requires an exact owner and prefers the new record over an owned legacy entry", async () => {
  const trigger = "inizio attività";
  const entry = {
    id: "protocol:inizio-attivita",
    userId: "owner",
    kind: "procedural",
    metadata: { namespace: "protocol", trigger, expansion: "Legacy" },
  };
  const rows = [
    { ...entry, userId: "other" },
    { ...entry, userId: undefined },
    { ...entry, kind: "working" },
    { ...entry, metadata: { ...entry.metadata, guest: true } },
    { ...entry, metadata: { ...entry.metadata, anonymous: true } },
  ];
  const memory = { async recall() { return rows; } };
  assert.equal(await findMatchingProtocol(memory, "owner", trigger), undefined);

  rows.push(entry);
  assert.equal((await findMatchingProtocol(memory, "owner", trigger)).expansion, "Legacy");
  rows.push({
    ...entry,
    id: "protocol:owner:inizio-attivita",
    metadata: { ...entry.metadata, expansion: "Current" },
  });
  assert.equal((await findMatchingProtocol(memory, "owner", trigger)).expansion, "Current");
});

test("guest, session and missing identities cannot read or save protocols", async () => {
  const memory = {
    async recall() { assert.fail("Unexpected memory read"); },
    async remember() { assert.fail("Unexpected memory write"); },
  };
  for (const id of [undefined, "", " ", " guest", "guest", "ANON", "anonymous", "unknown", "plaios-session:7", "a\0b"]) {
    await saveProtocol(memory, id, protocol("Apri posta"));
    assert.equal(await findMatchingProtocol(memory, id, "inizio attività"), undefined);
  }
});

test("owner-scoped legacy graph content can be recalled through the portable Memory API", async () => {
  const memory = {
    async recall() {
      return [{
        id: "legacy-entity",
        userId: "owner",
        kind: "procedural",
        content: { label: "inizio attività", instruction: "Apri agenda" },
        metadata: { namespace: "protocol", graphNodeType: "protocol" },
      }];
    },
  };
  assert.equal((await findMatchingProtocol(memory, "owner", "inizio attività")).expansion, "Apri agenda");
  assert.equal(await saveProtocol(memory, "owner", protocol("Apri note")), false);
});

test("a typed System 2 question preserves the provider's original usage report", async () => {
  const reports = [];
  const model = {
    async functionCall(_state, _definition, options) {
      options.onUsage({ model: "fast", inputTokens: 27, outputTokens: 0, calls: 1, estimated: false });

      return { arguments: { result: 1 } };
    },
  };
  await askWithFunctionCall(model, {}, { result: noul("ready") }, { onUsage: (item) => reports.push(item) });

  assert.deepEqual(reports, [{ model: "fast", inputTokens: 27, outputTokens: 0, calls: 1, estimated: false }]);
});
