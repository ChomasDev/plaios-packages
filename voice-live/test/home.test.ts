import assert from "node:assert/strict";
import { test } from "node:test";
import type { Capability, CapabilityCatalog, CapabilityResult } from "@plaios/core/domain";
import { VoiceLiveInput } from "../src/index.js";

const group = { entityId: "light.lampade_lounge", name: "Lampade Lounge", area: "Salotto", state: "on", brightness: 70 };
const scene = { entityId: "scene.lounge_cozy", name: "Cozy", state: "unknown" };
const inventory = [
  group,
  scene,
  { entityId: "light.floor", name: "Piantana", area: "Salotto", state: "on" },
  { entityId: "light.floor_segment_1", name: "Segment 1", area: "Salotto", state: "on" },
  { entityId: "scene.lounge_cinema", name: "Cinema", state: "unknown" },
  { entityId: "scene.cooking", name: "Cena", area: "Cucina", state: "unknown" },
  { entityId: "light.kitchen", name: "Lampada", area: "Cucina", state: "off" },
  { entityId: "switch.lounge", name: "Lampade Lounge", area: "Salotto", state: "on" },
  { entityId: "script.cozy", name: "Cozy", state: "off" },
];

interface Command {
  action: string;
  entityId: string | null;
  value: number | null;
  option: string | null;
}

function house(entities = inventory, write?: (command: Command) => CapabilityResult) {
  const commands: Command[] = [];
  const users: Array<string | undefined> = [];
  let reads = 0;
  let models = 0;

  const home: Capability<Command> = {
    manifest: { id: "home-assistant.control", name: "test.home", description: "Test", inputSchema: {} },
    docs: () => "",
    uiComponents: () => [],
    async execute(input, context) {
      users.push(context.userId);

      if (input.action === "get_states") {
        reads++;
        return { success: true, data: { entities } };
      }

      commands.push(input);

      if (write) return write(input);

      const device = entities.find((e) => e.entityId === input.entityId);
      const state = input.action === "turn_off" ? "off" : "on";

      return {
        success: true,
        data: {
          service: input.action === "activate" ? "scene.turn_on" : "light." + input.action,
          entities: [{ ...device, state, brightness: input.value }],
        },
      };
    },
  };
  const discovery: CapabilityCatalog = {
    async discover() { return [home.manifest]; },
    async get(id) { return id === home.manifest.id ? home : undefined; },
  };
  const bridge = new VoiceLiveInput({
    model: "gpt-live-1.2",
    language: "it",
    ownerId: "test",
    apiKey: "test",
    fetch: async () => Response.json({ transport: { sdp: "v=0\r\n" } }),
    capabilityDiscovery: discovery,
    system2: {
      processWithFunctions: async () => {
        models++;
        return { type: "text", text: "System 2" };
      },
    },
  }).microfrontendData();

  const session = bridge.connectLive("v=0\r\n");
  let turn = 0;

  return {
    async ask(text: string) {
      const { sessionKey } = await session;
      turn++;
      await bridge.remember(sessionKey, "user", text, turn);

      return bridge.delegate(sessionKey, turn, "test-" + turn);
    },
    commands,
    users,
    reads: () => reads,
    models: () => models,
  };
}

test("a named group handles both the room and its alias, without touching segments or switches", async () => {
  const home = house();
  const status = await home.ask("Mi sai dirmi lo stato attuale delle luci in lounge?");
  assert.match(status.answer, /accese al 70%/);
  assert.equal(home.commands.length, 0);

  const off = await home.ask("Riesci a spegnere tutte le luci in lounge? Che vado nel letto.");
  assert.match(off.answer, /spente/);
  assert.deepEqual(off.calls, ["test_home", "test_home"]);

  await home.ask("Mi accendi le luci del salotto, per favore?");
  await home.ask("Metti le luci in lounge al 30%.");

  assert.deepEqual(home.commands, [
    { entityId: group.entityId, action: "turn_off", option: null, value: null },
    { entityId: group.entityId, action: "turn_on", option: null, value: null },
    { entityId: group.entityId, action: "set_brightness", option: null, value: 30 },
  ]);
  assert.equal(home.reads(), 4);
  assert.ok(home.users.every((user) => user === "test"));
  assert.equal(home.models(), 0);
});

test("a scene uses its exact ID, then a read-only follow-up stays in that room", async () => {
  const home = house();
  const text = "Riusciresti a rimettere la scena Cozy?";
  assert.match((await home.ask(text)).answer, /Cozy attivata/);

  const list = await home.ask("Che altre scene ci sono?");
  assert.match(list.answer, /Cinema/);
  assert.doesNotMatch(list.answer, /Cena|Cozy/);
  assert.deepEqual(home.commands, [{ action: "activate", entityId: scene.entityId, option: null, value: null }]);
  assert.equal(home.models(), 0);
});

test("no shortcut for a negation, exception, delay, second action or non-light device", async () => {
  const home = house();

  for (const text of [
    "Non spegnere le luci della lounge",
    "Come faccio a spegnere le luci del salotto?",
    "Spegni le luci del salotto tranne la piantana",
    "Accendi le luci del salotto fra dieci minuti",
    "Spegni le luci in lounge e accendi quelle in cucina",
    "Disattiva la scena Cozy",
    "Apri il cancello",
  ]) {
    assert.equal((await home.ask(text)).answer, "System 2");
  }

  assert.equal(home.commands.length, 0);
});

test("missing rooms and duplicate scenes need clarification before a command", async () => {
  const home = house([...inventory, { ...scene, entityId: "scene.office_cozy" }]);
  await home.ask("Le luci in cucina sono accese?");
  assert.match((await home.ask("Mi spegni le luci?")).answer, /stanza/);
  assert.match((await home.ask("Attiva la scena Cozy")).answer, /quale/);
  assert.equal(home.commands.length, 0);
  assert.equal(home.models(), 0);
});

test("one failure or stale state cannot trigger another write or a false confirmation", async () => {
  for (const output of [
    { success: false, error: { code: "timeout", message: "Failed" } },
    { success: true, data: { entities: [group] } },
  ] as const) {
    const home = house(inventory, () => output);
    const result = await home.ask("Spegni le luci in lounge");
    assert.match(result.answer, /conferm/);
    assert.doesNotMatch(result.answer, /spente/);
    assert.equal(home.commands.length, 1);
    assert.equal(home.models(), 0);
  }
});

test("colloquial requests use one command per lamp and report an unresponsive light", async () => {
  const home = house([
    ...inventory.filter((e) => e !== group),
    { entityId: "light.sofa", name: "Divano", area: "Salotto", state: "unavailable" },
  ]);
  const result = await home.ask("Mi fai un po’ di luce in salotto?");
  assert.deepEqual(home.commands.map((command) => command.entityId), ["light.floor"]);
  assert.match(result.answer, /Piantana accesa/);
  assert.match(result.answer, /Divano non è disponibile/);
  assert.equal(home.models(), 0);
});

test("questions about capabilities and reported speech do not turn devices on", async () => {
  const home = house();

  for (const text of [
    "Devo spegnere le luci in salotto",
    "Hai spento le luci in cucina?",
    "Mi fai un esempio di come accendere le luci in sala?",
    "Ho detto a un amico spegni le luci in lounge",
  ]) {
    await home.ask(text);
  }

  assert.equal(home.commands.length, 0);
});

test("the Italian shortcut stops at the first protected write and reports the gate's decision", async () => {
  const failure = {
    success: false as const,
    error: { code: "APPROVAL_REQUIRED", message: "Ask in Main.", details: { approvalId: "a1" } },
  };
  const home = house([
    ...inventory.filter((e) => e !== group),
    { entityId: "light.sofa", name: "Divano", area: "Salotto", state: "off" },
  ], () => failure);
  const result = await home.ask("Accendi le luci in salotto");

  assert.deepEqual(result.approval, failure);
  assert.match(result.answer, /approval/i);
  assert.equal(home.commands.length, 1);
  assert.equal(home.models(), 0);
});

test("duplicate entity IDs and stale brightness never produce confident confirmations", async () => {
  const duplicate = house([...inventory, group]);
  const invalid = await duplicate.ask("Metti le luci in lounge al 30%");
  assert.equal(duplicate.commands.length, 0);
  assert.match(invalid.answer, /Nessun comando/);

  const stale = house(inventory, () => ({ success: true, data: { entities: [group] } }));
  const result = await stale.ask("Metti le luci in lounge al 30%");
  assert.match(result.answer, /non confermato/);
  assert.equal(stale.commands.length, 1);
});
