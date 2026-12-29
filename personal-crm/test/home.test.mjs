import assert from "node:assert/strict";
import test from "node:test";
import { SQLiteDatabaseProvider } from "@plaios/sqlite";
import { PersonalCrmCapability } from "@plaios/personal-crm";

const hour = 3_600_000;
const due = (hours) => new Date(Date.now() + hours * hour).toISOString();

test("what is due soon waits on the home and ticking it completes the follow-up", async (t) => {
  const provider = new SQLiteDatabaseProvider({ databasePath: ":memory:" });
  t.after(() => provider.close());
  const crm = new PersonalCrmCapability({ database: provider.scope("crm"), ownerId: "alice" });
  const { actions } = await crm.microfrontendData();
  const contact = await actions.apply({ action: "create", name: "Zoë", relationshipContext: "Torino" });
  const follow = (note, hours, responsible) =>
    actions.apply({ action: "follow_up", contactId: contact.id, note, dueAt: due(hours), responsible });
  await follow("Mandare il preventivo", 2, "me");
  await follow("Conferma della data", 70, "contact");

  const items = await crm.homeItems({ userId: "alice" });
  assert.deepEqual(items.map(({ kind, title }) => [kind, title]), [
    ["todo", "Risentire Zoë"],
    ["scheduled", "Zoë deve risponderti"],
  ]);
  assert.deepEqual(await crm.homeItems({ userId: "bob" }), []);
  assert.equal(await crm.settleHomeItem({ userId: "bob" }, items[0].id), false);

  assert.equal(await crm.settleHomeItem({ userId: "alice" }, items[0].id), true);
  assert.equal((await crm.homeItems({ userId: "alice" })).length, 1);
});
