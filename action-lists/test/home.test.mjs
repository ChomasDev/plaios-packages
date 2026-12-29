import assert from "node:assert/strict";
import test from "node:test";
import { SQLiteDatabaseProvider } from "@plaios/sqlite";
import { ListsCapability } from "@plaios/action-lists";

const owner = { userId: "alice" };

function fixture(t) {
  const provider = new SQLiteDatabaseProvider({ databasePath: ":memory:" });
  t.after(() => provider.close());

  return new ListsCapability({ database: provider.scope("lists"), ownerId: "alice" });
}

test("the owner edits lists on the page and ticks items from the home", async (t) => {
  const lists = fixture(t);
  const { actions } = await lists.microfrontendData();
  await actions.edit("add", "Spesa", ["Latte", "Pane"]);

  const items = await lists.homeItems(owner);
  assert.deepEqual(items.map(({ kind, title, detail }) => [kind, title, detail]), [
    ["todo", "Latte", "Spesa"],
    ["todo", "Pane", "Spesa"],
  ]);

  assert.equal(await lists.settleHomeItem(owner, items[0].id), true);
  assert.equal(await lists.settleHomeItem(owner, items[0].id), false);
  assert.deepEqual((await actions.refresh()).lists, [{ listName: "Spesa", open: ["Pane"], completed: ["Latte"] }]);

  await actions.edit("reopen", "Spesa", ["Latte"]);
  const { lists: [spesa] } = await actions.edit("remove", "Spesa", ["Pane"]);
  assert.deepEqual(spesa, { listName: "Spesa", open: ["Latte"], completed: [] });
  await assert.rejects(actions.edit("show", "Spesa", ["Latte"]), /non valida/);
});

test("nobody else sees or ticks the owner's items", async (t) => {
  const lists = fixture(t);
  const { actions } = await lists.microfrontendData();
  await actions.edit("add", "Regali", ["Libro"]);
  const [item] = await lists.homeItems(owner);

  assert.deepEqual(await lists.homeItems({ userId: "bob" }), []);
  assert.equal(await lists.settleHomeItem({ userId: "bob" }, item.id), false);
});
