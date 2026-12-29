import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SQLiteDatabaseProvider } from "@plaios/sqlite";
import { PersonalCrmCapability } from "@plaios/personal-crm";
import PersonalCrmPage from "@plaios/personal-crm/web/action";

const alice = { userId: "alice", sessionId: "shared", runId: "r", callId: "c", startedAt: new Date() };
const bob = { ...alice, userId: "bob" };
const component = { instanceId: "action:personal-crm", kind: "action", id: "personal-crm.action", config: {} };
const profile = { action: "create", name: "Zoë Stone", relationshipContext: "Met at the Turin meetup" };
const hour = 3_600_000;
const due = (hours) => new Date(Date.now() + hours * hour).toISOString();

function fixture(t, options = {}) {
  const provider = new SQLiteDatabaseProvider({ databasePath: ":memory:" });
  t.after(() => provider.close());
  const database = provider.scope("personal-crm");
  const events = [];
  const tool = new PersonalCrmCapability({
    database,
    ownerId: "alice",
    events: { async publish(event) { events.push(event); } },
    ...options,
  });

  return { tool, database, events };
}

async function data(tool, input, context = alice) {
  const result = await tool.execute(input, context);
  assert.equal(result.success, true, JSON.stringify(result.error));

  return result.data;
}

test("a strict tool exposes contact creation, search and dated manual history", async (t) => {
  const { tool } = fixture(t);
  const schema = tool.manifest.inputSchema;
  assert.equal(tool.manifest.id, "personal.crm");
  assert.deepEqual(tool.manifest.execution.idempotentActions, ["list", "show", "search", "priorities"]);
  assert.equal(schema.additionalProperties, false);
  assert.equal(Object.hasOwn(schema.properties, "context"), false);
  assert.deepEqual(schema.required, Object.keys(schema.properties));
  assert.match(tool.docs(), /follow_up/);
  const empty = Object.fromEntries(schema.required.map((key) => [key, null]));
  const { contact } = await data(tool, { ...empty, ...profile });
  const contactId = contact.id;
  const occurredAt = "2024-12-01T10:30:00+02:00";
  await data(tool, { action: "interact", contactId, note: "Discussed logistics", occurredAt });
  await data(tool, { action: "interact", contactId, note: "Shared feedback" });
  await data(tool, { action: "update", contactId, name: "Zoë C." });

  for (const query of ["ZOE\u0308", "turin", "LOGISTICS"]) {
    const { contacts } = await data(tool, { action: "search", query });
    assert.equal(contacts.length, 1);
    assert.equal(contacts[0].name, "Zoë C.");
    assert.equal(contacts[0].context, profile.relationshipContext);
    assert.equal(contacts[0].interactions, undefined);
  }

  const { contact: saved } = await data(tool, { action: "show", contactId });
  assert.equal(saved.interactions[0].note, "Shared feedback");
  assert.equal(saved.interactions[1].occurredAt, "2024-12-01T08:30:00.000Z");
  assert.equal((await data(tool, { action: "search", query: "missing" })).contacts.length, 0);
});

test("priorities include overdue and upcoming commitments, preserve changes and close once", async (t) => {
  const { tool, events } = fixture(t);
  const { contact } = await data(tool, profile);
  const contactId = contact.id;
  const overdue = due(-1);
  const upcoming = due(24);
  const future = due(9 * 24);
  const add = { action: "follow_up", contactId };
  await data(tool, { ...add, note: "Check terms", dueAt: future });
  await data(tool, { ...add, note: "Get the quote", dueAt: upcoming, responsible: "contact" });
  await data(tool, { ...add, note: "Send proposal", dueAt: overdue });
  const { priorities } = await data(tool, { action: "priorities" });
  assert.deepEqual(priorities.map(({ note }) => note), ["Send proposal", "Get the quote"]);
  assert.deepEqual(priorities.map(({ overdue }) => overdue), [true, false]);
  assert.equal(priorities[1].responsible, "contact");
  const summary = await tool.mainSummary(alice);
  assert.equal(summary.status, "attention");
  assert.equal(summary.items[0].id, priorities[0].followUpId);
  assert.doesNotMatch(JSON.stringify(summary), /Turin|proposal/);

  const target = { contactId, followUpId: priorities[0].followUpId };
  const postponed = due(48);
  await data(tool, { ...target, action: "snooze", dueAt: postponed });
  const close = { ...target, action: "complete", note: "Confirmed in person" };
  const { contact: updated } = await data(tool, close);
  const done = updated.followUps.find(({ id }) => id === target.followUpId);
  assert.ok(done.completedAt);
  assert.equal(done.outcome, close.note);
  assert.equal(done.postponements[0].from, overdue);
  assert.equal(done.postponements[0].to, postponed);
  assert.equal((await tool.execute(close, alice)).error.code, "FOLLOW_UP_CLOSED");
  const retry = { ...target, action: "snooze", dueAt: future };
  assert.equal((await tool.execute(retry, alice)).error.code, "FOLLOW_UP_CLOSED");
  assert.equal((await data(tool, { action: "priorities" })).priorities.length, 1);
  assert.equal((await data(tool, { action: "search", query: "proposal" })).contacts.length, 1);
  assert.equal(events.at(-1).type, "crm.follow_up.completed");
  assert.equal(events.at(-1).correlationId, target.followUpId);
  assert.equal(events.length, 6);
  assert.ok(events.every((event) => event.userId === "alice"));
  assert.doesNotMatch(JSON.stringify(events), /Zoë|meetup|proposal|terms|quote|Confirmed|\d{4}-\d{2}-\d{2}T/);
});

test("users sharing a chat stay separate and the web bridge is bound to the configured owner", async (t) => {
  const { tool, database } = fixture(t);
  const { contact } = await data(tool, profile);
  const contactId = contact.id;
  await data(tool, { action: "create", name: "Private to Bob" }, bob);
  assert.equal((await tool.mainSummary(bob)).status, "idle");
  assert.equal((await data(tool, { action: "list" }, bob)).contacts.length, 1);
  for (const input of [{ action: "show", contactId }, { action: "update", contactId, name: "Overwritten" }]) {
    assert.equal((await tool.execute(input, bob)).error.code, "CONTACT_NOT_FOUND");
  }

  for (const [context, code] of [
    [{ ...alice, metadata: { guest: true } }, "GUEST_DENIED"],
    [{ ...alice, userId: undefined, metadata: { channel: "web" } }, "IDENTITY_REQUIRED"],
    [{ ...alice, userId: "guest" }, "IDENTITY_REQUIRED"],
    [{ ...alice, userId: "Anonymous" }, "IDENTITY_REQUIRED"],
    [{ ...alice, userId: " " }, "IDENTITY_REQUIRED"],
  ]) {
    assert.equal((await tool.execute({ action: "list" }, context)).error.code, code);
  }

  assert.equal((await tool.execute({ ...profile, ownerId: "bob" }, alice)).error.code, "VALIDATION_ERROR");
  const bridge = await tool.microfrontendData();
  assert.equal(bridge.contacts.length, 1);
  assert.equal(bridge.contacts[0].id, contactId);
  assert.doesNotMatch(JSON.stringify(bridge), /Private to Bob|alice/);
  await assert.rejects(bridge.actions.apply({ ...profile, userId: "bob" }));
  const disabled = await new PersonalCrmCapability({ database }).microfrontendData();
  assert.equal(disabled.ownerConfigured, false);
  assert.deepEqual(disabled.contacts, []);
  assert.equal(disabled.actions, undefined);
});

test("rejects invalid dates, unknown fields, cancelled edits and wrong follow-up IDs", async (t) => {
  const { tool, events } = fixture(t);
  const { contact } = await data(tool, profile);
  const contactId = contact.id;
  const followUp = { action: "follow_up", contactId, note: "Send update", dueAt: due(4) };
  for (const input of [
    null, {}, { action: "send" }, { action: "list", extra: null },
    { action: "create", name: " " }, { ...profile, name: 7 }, { ...profile, relationshipContext: "x".repeat(5000) },
    { action: "update", contactId }, { action: "interact", contactId, note: "" },
    { action: "interact", contactId, note: "Future", occurredAt: due(1) },
    { ...followUp, dueAt: "2026-02-30T12:00:00Z" }, { ...followUp, dueAt: "2026-11-20T11:00" },
    { ...followUp, dueAt: "invalid" }, { ...followUp, responsible: "other" },
  ]) {
    assert.equal((await tool.execute(input, alice)).error.code, "VALIDATION_ERROR", JSON.stringify(input));
  }

  const cancelled = await tool.execute(followUp, { ...alice, signal: AbortSignal.abort() });
  assert.equal(cancelled.error.code, "ABORTED");
  assert.equal(events.length, 1);
  const { contact: saved } = await data(tool, followUp);
  const followUpId = saved.followUps[0].id;
  const invalid = { action: "snooze", contactId, followUpId, dueAt: due(1) };
  assert.equal((await tool.execute(invalid, alice)).error.code, "VALIDATION_ERROR");
  const wrong = { action: "complete", contactId, followUpId: "missing" };
  assert.equal((await tool.execute(wrong, alice)).error.code, "FOLLOW_UP_NOT_FOUND");
  assert.equal((await data(tool, { action: "show", contactId })).contact.followUps[0].dueAt, followUp.dueAt);
});

test("the React surface and owner bridge manage contacts and follow-ups end to end", async (t) => {
  const { tool } = fixture(t);
  const { actions } = await tool.microfrontendData();
  const contact = await actions.apply(profile);
  const contactId = contact.id;
  const saved = await actions.apply({ action: "follow_up", contactId, note: "Send deck", dueAt: due(1) });
  const dashboard = await actions.refresh();
  const html = renderToStaticMarkup(createElement(PersonalCrmPage, { component, data: dashboard }));
  assert.match(html, /Zoë Stone/);
  assert.match(html, /Send deck/);
  assert.match(html, /Rinvia/);
  assert.match(html, /Registra conversazione/);
  assert.match(html, /1 impegno aperto/);
  assert.match(html, /value="contact">Il contatto/);
  assert.doesNotMatch(html, /Snooze|Log interaction|Open commitments/);
  await actions.apply({ action: "complete", contactId, followUpId: saved.followUps[0].id });
  assert.equal((await actions.refresh()).priorities.length, 0);
  assert.equal((await tool.mainSummary(bob)).status, "idle");
});

test("serializes concurrent writes, retries failed initialization and keeps committed edits on bus failure", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const { tool, database } = fixture(t, { events: { async publish() { throw new Error("bus failure"); } } });
  const init = database.init.bind(database);
  let attempts = 0;
  database.init = (schema) => ++attempts === 1 ? Promise.reject(new Error("secret/path")) : init(schema);
  const failed = await tool.execute(profile, alice);
  assert.equal(failed.error.code, "CRM_STORAGE_ERROR");
  assert.doesNotMatch(JSON.stringify(failed), /secret/);
  const { contact } = await data(tool, profile);
  const contactId = contact.id;
  await Promise.all(Array.from({ length: 10 }, (_, index) =>
    data(tool, { action: "interact", contactId, note: "Note " + index })));
  const after = await data(tool, { action: "show", contactId });
  assert.equal(after.contact.interactions.length, 10);
  assert.equal(attempts, 2);
  assert.equal(warn.mock.callCount(), 11);
  assert.doesNotMatch(JSON.stringify(warn.mock.calls.map((call) => call.arguments)), /bus failure|Zoë|Note/);
  database.get = async () => { throw new Error("owner/private.sqlite"); };
  await assert.rejects(tool.microfrontendData(), (error) => !error.message.includes("private.sqlite"));
});

test("contact history survives an SQLite restart and remains isolated by namespace", async (t) => {
  const dir = await mkdtemp(join(import.meta.dirname, "crm-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const databasePath = join(dir, "test.sqlite");
  const first = new SQLiteDatabaseProvider({ databasePath });
  const tool = new PersonalCrmCapability({ database: first.scope("crm") });
  const { contact } = await data(tool, profile);
  const input = { action: "interact", contactId: contact.id, note: "Met in person" };
  await data(tool, input);
  await first.close();
  const next = new SQLiteDatabaseProvider({ databasePath });
  t.after(() => next.close());
  const restored = new PersonalCrmCapability({ database: next.scope("crm") });
  const isolated = new PersonalCrmCapability({ database: next.scope("another") });
  const saved = await data(restored, { action: "show", contactId: contact.id });
  assert.equal(saved.contact.interactions[0].note, input.note);
  assert.deepEqual((await data(isolated, { action: "list" })).contacts, []);
});
