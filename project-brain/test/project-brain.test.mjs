import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { SQLiteDatabaseProvider } from "@plaios/sqlite";
import { ProjectBrain } from "../dist/src/index.js";

const start = Date.parse("2026-03-04T10:00:00Z");
const hour = 3_600_000;
const owner = "owner";
const context = { userId: owner, startedAt: new Date(start), runId: "run", callId: "call" };
const input = (action, data = {}) => ({
  action, project: null, text: null, trigger: null, expiresAt: null, cooldownHours: null, id: null, ...data,
});

function message(text, id = "turn", userId = owner, sessionId = "first") {
  return { text, id, userId, sessionId, channel: "telegram", createdAt: new Date(start) };
}

function fixture(t, options = {}) {
  const provider = new SQLiteDatabaseProvider({ databasePath: ":memory:" });
  const database = provider.scope("project-brain");
  let time = start;
  const brain = new ProjectBrain({ database, ownerId: owner, now: () => new Date(time), ...options });

  t.after(() => provider.close());

  async function run(action, data = {}, userId = owner) {
    const result = await brain.execute(input(action, data), { ...context, userId });
    assert.equal(result.success, true, JSON.stringify(result));
    return result.data;
  }

  return { brain, run, advance: (hours) => { time += hours * hour; } };
}

async function recall(brain, ...args) {
  const fragments = await brain.contextFor(message(...args));
  return fragments.map(({ label, text }) => label + " " + text).join("\n");
}

test("project names match whole words, use the longest name and keep decisions across sessions", async (t) => {
  const { brain, run } = fixture(t);
  await run("decision", { project: "Atlas", text: "Deploy on Friday" });
  await run("fact", { project: "Atlas Web", text: "Use Porto" });
  await run("fact", { project: "Luna", text: "Key lime" });

  const text = await recall(brain, "Dov’è ATLAS Web?", "another", owner, "new");
  assert.match(text, /Use Porto/);
  assert.doesNotMatch(text, /Friday|lime/);
  assert.match(await recall(brain, "Atlas?"), /Deploy on Friday/);
  assert.equal(await recall(brain, "Atlasian"), "");
  assert.equal((await run("show", { project: "ATLAS" })).entries.length, 1);
  assert.equal((await run("list")).projects.length, 3);
});

test("a new project is empty, not an error, and begins with its first note", async (t) => {
  const { run } = fixture(t);

  assert.deepEqual(await run("show", { project: "Lido" }), { project: "Lido", entries: [] });
  await run("fact", { project: "Lido", text: "Open in June" });
  assert.equal((await run("show", { project: "Lido" })).entries.length, 1);
});

test("saved notes survive restart and repeated saves are idempotent", async (t) => {
  const path = await mkdtemp(join(tmpdir(), "plaios-brain-"));
  const databasePath = join(path, "memory.sqlite");
  t.after(() => rm(path, { force: true, recursive: true }));

  const first = new SQLiteDatabaseProvider({ databasePath });
  const brain = new ProjectBrain({ database: first.scope("test") });
  const save = input("fact", { project: "Lido", text: "Staging is blue" });
  await Promise.all([brain.execute(save, context), brain.execute(save, context)]);
  await first.close();

  const second = new SQLiteDatabaseProvider({ databasePath });
  try {
    const restored = new ProjectBrain({ database: second.scope("test") });
    const result = await restored.execute(input("show", { project: "Lido" }), context);
    assert.deepEqual(result.data.entries.map((entry) => entry.text), ["Staging is blue"]);
  } finally {
    await second.close();
  }
});

test("a trigger is owner-scoped, expires, observes cooldown and can be paused or removed", async (t) => {
  const { brain, run, advance } = fixture(t);
  const reminder = await run("remind", {
    trigger: "caffè tostato",
    text: "Check stock",
    cooldownHours: 2,
    expiresAt: new Date(start + 5 * hour).toISOString(),
  });

  assert.equal(await recall(brain, "caffè tostato", "foreign", "other"), "");
  assert.equal(await recall(brain, "caffettiera tostato"), "");
  assert.equal(await recall(brain, "caffè"), "");

  const both = await Promise.all(["a", "b"].map((id) => recall(brain, "Tostato il CAFFE?", id)));
  assert.equal(both.filter((text) => text.includes("Check stock")).length, 1);

  advance(1);
  assert.equal(await recall(brain, "caffè tostato", "c"), "");

  advance(1);
  await run("pause", { id: reminder.id });
  assert.equal(await recall(brain, "caffè tostato", "d"), "");
  await run("resume", { id: reminder.id });
  assert.match(await recall(brain, "caffè tostato", "e"), /Check stock/);

  advance(3);
  assert.equal(await recall(brain, "caffè tostato", "f"), "");
  assert.equal((await run("list")).reminders[0].status, "expired");

  await run("forget", { id: reminder.id });
  assert.deepEqual((await run("list")).reminders, []);
});

test("restricts project reminders and falls back to the same session for short follow-ups", async (t) => {
  const { brain, run } = fixture(t);
  await run("remind", { project: "Flora", trigger: "preview", text: "Check logo" });
  await run("decision", { project: "Flora", text: "Use teal" });
  await run("decision", { project: "Grove", text: "Use green" });
  assert.doesNotMatch(await recall(brain, "Grove preview"), /logo|teal/);

  await brain.recordTurn(message("Working on Flora", "1"), "How about the home page?");
  assert.match(await recall(brain, "E la preview?", "2"), /Check logo/);
  assert.doesNotMatch(await recall(brain, "E la preview?", "3", owner, "second"), /teal|logo/);
});

test("never falls back to the web owner for guests, anonymous input or a forged owner field", async (t) => {
  const { brain, run } = fixture(t);
  const note = await run("fact", { project: "Harbor", text: "local only" });
  const guest = { ...message("Harbor"), metadata: { guest: true } };
  const anonymous = { ...message("Harbor"), userId: undefined };
  const policy = { ...message("Harbor"), guest: { instructions: "Take messages only" } };
  for (const other of [guest, policy, anonymous, message("Harbor", "1", "other")]) {
    assert.deepEqual(await brain.contextFor(other), []);
  }

  const remove = input("forget", { id: note.id });
  for (const actor of [guest, anonymous, { userId: "other" }]) {
    assert.equal((await brain.execute(remove, { ...context, ...actor })).success, false);
  }

  assert.equal((await brain.execute({ ...remove, owner: "owner" }, context)).success, false);
  assert.equal((await run("show", { project: "Harbor" })).entries.length, 1);
  assert.equal((await brain.mainSummary({ userId: "other" })).items.length, 0);
});

test("retains a bounded, chronological branch and safely forgets it", async (t) => {
  const { brain, run, advance } = fixture(t, { historyLimit: 3 });

  await brain.recordTurn(message("Choose a fabric", "1"), "Stale");
  advance(1);
  await brain.recordTurn(message("Repair telescope casing", "2"), "The bracket is loose");
  advance(1);
  await brain.recordTurn(message("Yes, use that", "3"), "Use brass");
  advance(1);
  await brain.recordTurn(message("Learn piano", "4"), "Practice scales");
  await brain.recordTurn(message("Learn piano", "4"), "Practice scales");

  const branches = (await run("list")).branches;
  assert.equal(branches.length, 2);
  assert.equal(branches.reduce((sum, item) => sum + item.count, 0), 3);
  const id = branches.find((item) => item.title.includes("telescope")).id;
  const branch = await run("branch", { id });
  assert.deepEqual(branch.turns.map((turn) => turn.answer), ["The bracket is loose", "Use brass"]);

  const recalled = await recall(brain, "How was the telescope repaired?", "5", owner, "other");
  assert.match(recalled, /brass/);
  assert.doesNotMatch(recalled, /scales|Stale/);
  assert.equal(await recall(brain, "telescope", "6", "other"), "");
  assert.equal((await brain.execute(input("branch", { id }), { ...context, userId: "other" })).success, false);

  await run("forget", { id });
  assert.equal(await recall(brain, "telescope", "7"), "");
});

test("keeps labels and text inside the context budget without consuming unseen reminders", async (t) => {
  const { brain, run } = fixture(t, { contextBudget: 256 });
  for (let index = 0; index < 3; index += 1) {
    await run("remind", { trigger: "release", text: index + "x".repeat(145) });
  }

  const seen = new Set();
  for (const id of ["1", "2", "3"]) {
    const text = await recall(brain, "release", id);
    assert.ok(text.length > 0 && text.length <= 256);
    seen.add(text);
  }

  assert.equal(seen.size, 3);
  assert.equal(await recall(brain, "release", "4"), "");
});

test("validates the action shape, expiry, cooldown and configuration before writing", async (t) => {
  const { brain, run } = fixture(t);
  const base = input("remind", { text: "check inventory", trigger: "release" });

  for (const bad of [null, {}, { ...base, trigger: "*" }, { ...base, expiresAt: "yesterday" },
    { ...base, expiresAt: new Date(start).toISOString() }, { ...base, cooldownHours: 0 },
    { ...base, id: "foreign" }, input("decision", { text: "missing project" })]) {
    const result = await brain.execute(bad, context);
    assert.equal(result.error.code, "VALIDATION_ERROR");
  }

  assert.deepEqual((await run("list")).reminders, []);
  assert.throws(() => fixture(t, { contextBudget: -10 }), /contextBudget/);
});

test("the web bridge is pinned to its owner, incognito by default and read-only for summary", async (t) => {
  const { brain, run } = fixture(t);
  const remote = await run("decision", { project: "Other", text: "private" }, "other");
  const { actions, snapshot } = await brain.microfrontendData();
  assert.equal(snapshot.entries.length, 0);
  assert.deepEqual(await actions.open(remote.id), []);
  await assert.rejects(actions.edit(input("forget", { id: remote.id })), /not found/);

  const first = await actions.edit(input("decision", { project: "Terra", text: "Use violet" }));
  const second = await actions.edit(input("remind", { text: "Check stamps", trigger: "shipment" }));
  assert.equal(first.entries.length, 1);
  assert.equal(second.entries.length, 2);

  const summary = await brain.mainSummary({ userId: owner });
  assert.equal(summary.items[0].title, "Terra");
  assert.doesNotMatch(JSON.stringify(summary), /Use violet|private|Check stamps/);
  assert.deepEqual(await actions.refresh(), second);
  assert.equal((await run("show", { project: "Other" }, "other")).entries.length, 1);

  const { brain: withoutOwner } = fixture(t, { ownerId: undefined });
  await withoutOwner.execute(input("decision", { project: "Private", text: "Secret" }), context);
  assert.deepEqual(await withoutOwner.microfrontendData(), {});
});

test("emits only owner-scoped metadata without blocking storage on delivery failure", async (t) => {
  const published = [];
  const events = {
    publish: async (event) => {
      published.push(event);
      if (event.type === "project.memory.changed") throw new Error("offline");
    },
  };
  const { brain, run } = fixture(t, { events });
  await run("remind", { trigger: "stamps", text: "Private reminder" });
  assert.match(await recall(brain, "stamps"), /Private reminder/);
  assert.deepEqual(published, [
    { type: "project.memory.changed", userId: owner, data: { action: "remind" } },
    { type: "project.reminder.matched", userId: owner, data: { count: 1 } },
  ]);
});

test("does not copy guest traffic, private keys, proactive messages or project tool turns into topics", async (t) => {
  const { brain, run } = fixture(t);
  const unsafe = message("api_key=never-store", "0");
  const guest = { ...message("guest question", "1"), metadata: { guest: true } };
  const proactive = { ...message("report", "2"), metadata: { proactive: true } };
  const managed = message("Forget that topic", "3");
  const trace = { runId: "a", tools: [{ capabilityId: "project.brain", ok: true, durationMs: 1 }] };

  for (const turn of [unsafe, guest, proactive]) await brain.recordTurn(turn, "Do not keep");
  await brain.recordTurn(managed, "Removed", trace);
  await brain.recordTurn(message("Credentials", "4"), "-----BEGIN PRIVATE KEY-----");
  assert.deepEqual((await run("list")).branches, []);
  assert.equal((await brain.execute(
    input("fact", { project: "Ops", text: "password=1234" }), context,
  )).error.code, "VALIDATION_ERROR");
});

test("a reminder cannot leak back through a saved answer while paused", async (t) => {
  const { brain, run } = fixture(t);
  const reminder = await run("remind", { trigger: "launch", text: "Review failover" });
  const first = message("launch", "1");
  assert.deepEqual((await brain.contextFor(first)).map((item) => item.text), ["Review failover"]);
  await brain.recordTurn(first, "Review failover");
  await run("pause", { id: reminder.id });

  assert.doesNotMatch(await recall(brain, "launch", "2"), /Review failover/);
});

test("zero history keeps intentional notes, suppresses turn excerpts and refuses cancelled edits", async (t) => {
  const { brain, run } = fixture(t, { historyLimit: 0 });
  const signal = AbortSignal.abort();
  const result = await brain.execute(input("decision", { project: "Halo", text: "Drop" }), { ...context, signal });
  assert.equal(result.error.code, "ABORTED");
  await assert.rejects(brain.mainSummary({ userId: owner, signal }), { name: "AbortError" });

  await run("fact", { project: "Halo", text: "Keep" });
  await brain.recordTurn(message("Halo draft"), "Unconfirmed");
  assert.deepEqual((await run("list")).branches, []);
  const recalled = await recall(brain, "Halo", "other");
  assert.match(recalled, /Keep/);
  assert.doesNotMatch(recalled, /Unconfirmed|Drop/);
});

test("separates topics within one project and prioritizes a matching decision over newer notes", async (t) => {
  const { brain, run, advance } = fixture(t, { contextBudget: 256 });
  await run("decision", { project: "Atlas", text: "Billing uses coins" });
  await brain.recordTurn(message("Atlas billing", "1"), "Ten installments");
  await brain.recordTurn(message("Atlas icon", "2"), "A red fox");
  assert.equal((await run("list")).branches.length, 2);

  for (let i = 0; i < 5; i++) {
    advance(1);
    await run("fact", { project: "Atlas", text: "Palette " + i + " " + "x".repeat(100) });
  }

  assert.match(await recall(brain, "Atlas billing", "3"), /Billing uses coins/);
});

test("closes a short follow-up after the same session has been idle for two hours", async (t) => {
  const { brain, run, advance } = fixture(t);
  await run("decision", { project: "Atlas", text: "Use violet" });
  await brain.recordTurn(message("Working on Atlas"), "Finish the banner");
  advance(3);
  assert.equal(await recall(brain, "And the cost?", "2"), "");
});

test("the public contract cannot delegate reads, edits or reminders to another owner", async (t) => {
  const { brain, run } = fixture(t);
  const remote = await run("remind", { text: "Other user's note", trigger: "landing" }, "other");
  const { actions } = await brain.microfrontendData();

  for (const action of ["pause", "forget", "resume"]) {
    await assert.rejects(actions.edit(input(action, { id: remote.id })), /not found/);
  }

  await assert.rejects(
    actions.edit({ ...input("fact", { project: "One", text: "Two" }), userId: "other" }),
    /documented project_brain fields/,
  );

  const schema = brain.manifest.inputSchema;
  assert.equal(schema.additionalProperties, false);
  assert.deepEqual(schema.required, Object.keys(schema.properties));
  assert.equal(schema.properties.userId, undefined);
  assert.equal(schema.properties.ownerId, undefined);
  assert.deepEqual(await actions.refresh(), { entries: [], projects: [], branches: [] });
  assert.match(await recall(brain, "landing", "4", "other"), /Other user's note/);
});

test("keeps a comparison out of both individual project histories", async (t) => {
  const { brain, run } = fixture(t);
  await run("fact", { project: "Orion", text: "Green" });
  await run("fact", { project: "Aster", text: "Blue" });
  await brain.recordTurn(message("Orion dashboard", "1"), "Primary color");
  await brain.recordTurn(message("Compare Orion and Aster dashboard", "2"), "Side by side review");

  const comparison = await recall(brain, "Compare Orion and Aster", "3");
  assert.match(comparison, /Green/);
  assert.match(comparison, /Blue/);
  assert.doesNotMatch(await recall(brain, "Orion dashboard", "4"), /Side by side review|Blue/);
});

test("never aliases distinct project names that contain language identifiers", async (t) => {
  const { brain, run } = fixture(t);
  await run("fact", { project: "SDK C++", text: "Use CLion" });
  await run("fact", { project: "SDK C#", text: "Use Rider" });

  const text = await recall(brain, "SDK C++");
  assert.match(text, /CLion/);
  assert.doesNotMatch(text, /Rider/);
});
