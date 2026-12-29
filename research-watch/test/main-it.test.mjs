import assert from "node:assert/strict";
import test from "node:test";
import { ResearchWatch } from "../dist/src/index.js";

test("Italian Main counts saved sources without changing the research topic", async () => {
  const owner = { userId: "alice", locale: "it" };
  const topics = [];
  const research = new ResearchWatch({
    ownerId: owner.userId,
    database: { async init() {}, async get() { return { topics }; } },
  });

  const empty = await research.mainSummary(owner);
  assert.equal(empty.icon, "telescope");
  assert.match(empty.description, /Aggiungi un argomento/);

  const topic = { id: "solar", topic: "Solar storage", checkedAt: null, sources: [] };
  topics.push(topic);
  assert.match((await research.mainSummary(owner)).items[0].detail, /Prima ricerca/);

  topic.checkedAt = Date.now();
  topic.sources.push({ title: "Private source" });
  const summary = await research.mainSummary(owner);
  assert.deepEqual(summary.metrics[1], { label: "Fonti", value: 1 });
  assert.equal(summary.items[0].title, "Solar storage");
  assert.equal(summary.items[0].detail, "1 fonte salvata");
  assert.doesNotMatch(JSON.stringify(summary), /Private source/);

  const original = await research.mainSummary({ userId: owner.userId });
  assert.equal(original.items[0].detail, "1 source saved");
  assert.equal("description" in original, false);
  assert.equal("icon" in original, false);

  topic.lastError = "Web search failed. Check the provider and try again.";
  assert.match((await research.mainSummary(owner)).items[0].detail, /ricerca non riuscita/);
});
