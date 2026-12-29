import assert from "node:assert/strict";
import test from "node:test";
import { DailyBriefingAdapter } from "@plaios/daily-briefing";

test("Italian Main reads the local briefing and keeps the configured time zone", async () => {
  const owner = { userId: "alice", locale: "it" };
  const snapshot = { settings: { enabled: false, time: "07:45", timezone: "Europe/Rome" } };
  const briefing = new DailyBriefingAdapter({
    ownerId: owner.userId,
    database: { async init() {}, async get() { return { snapshot }; } },
    main: { summaries: () => assert.fail("Main must not be queried recursively") },
  });

  const empty = await briefing.mainSummary(owner);
  assert.equal(empty.icon, "sunrise");
  assert.match(empty.description, /Genera il primo riepilogo/);

  snapshot.settings.enabled = true;
  snapshot.latest = { highlights: [{ status: "attention" }] };
  const summary = await briefing.mainSummary(owner);
  assert.equal(summary.description, "Ogni giorno alle 07:45 Europe/Rome");
  assert.deepEqual(summary.metrics, [
    { label: "Aggiornamenti", value: 1 },
    { label: "Da verificare", value: 1 },
  ]);

  const original = await briefing.mainSummary({ userId: owner.userId });
  assert.equal(original.description, "Daily at 07:45 Europe/Rome");
  assert.equal("icon" in original, false);

  snapshot.lastCheck = { result: "failed" };
  assert.match((await briefing.mainSummary(owner)).description, /Controlla/);
});
