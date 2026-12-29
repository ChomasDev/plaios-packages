import assert from "node:assert/strict";
import test from "node:test";
import { SQLiteDatabaseProvider } from "@plaios/sqlite";
import { CronjobAdapter } from "../dist/src/index.js";

function fixture() {
  const callbacks = [];
  const scheduler = {
    validate: (expression) => expression.trim().split(/\s+/).length === 5,
    schedule: (_expression, callback) => {
      callbacks.push(callback);
      return { destroy() {} };
    },
  };
  const provider = new SQLiteDatabaseProvider({ databasePath: ":memory:" });
  const adapter = new CronjobAdapter({
    database: provider.scope("cronjob"),
    scheduler,
    defaultTimezone: "Europe/Rome",
    preferredOutputChannel: "telegram",
    userId: "thomas",
  });
  return { adapter, callbacks, provider };
}

test("the live input and management capability share one scheduler", async () => {
  const { adapter, callbacks, provider } = fixture();
  const messages = [];
  const listening = adapter.start(async (message) => messages.push(message));
  await new Promise((resolve) => setImmediate(resolve));

  const added = await adapter.execute({
    action: "add",
    idOrName: null,
    name: "weekday-brief",
    cronExpression: "0 9 * * 1-5",
    prompt: "Create the weekday brief",
    timezone: null,
    preferredOutputChannel: null,
  }, { callId: "test", userId: "thomas" });

  assert.equal(added.success, true);
  assert.equal(callbacks.length, 1);
  await callbacks[0]();
  assert.equal(messages.length, 1);
  assert.equal(messages[0].metadata.preferredOutputChannel, "telegram");
  assert.equal(messages[0].userId, "thomas");
  assert.equal(messages[0].metadata.proactive, true);

  await adapter.stop();
  await listening;
  await provider.close();
});

test("rejects second-level schedules by default and persists lifecycle changes", async () => {
  const { adapter, provider } = fixture();
  const invalid = await adapter.execute({
    action: "add",
    idOrName: null,
    name: "too-fast",
    cronExpression: "*/5 * * * * *",
    prompt: "Run too often",
    timezone: null,
    preferredOutputChannel: null,
  }, { callId: "test", userId: "thomas" });
  assert.equal(invalid.success, false);

  await adapter.addCronjob({
    name: "daily",
    cronExpression: "0 9 * * *",
    prompt: "Daily status",
  });
  await adapter.suspendCronjob("daily");
  assert.equal((await adapter.listCronjobs())[0].status, "suspended");
  await adapter.resumeCronjob("daily");
  assert.equal((await adapter.listCronjobs())[0].status, "active");
  await adapter.removeCronjob("daily");
  assert.equal((await adapter.listCronjobs()).length, 0);

  await adapter.close();
  await provider.close();
});

test("the home shows the next runs and the last failure", async () => {
  const provider = new SQLiteDatabaseProvider({ databasePath: ":memory:" });
  const next = new Date(Date.now() + 3_600_000);
  let run;
  const adapter = new CronjobAdapter({
    database: provider.scope("cronjob"),
    userId: "thomas",
    scheduler: {
      validate: () => true,
      schedule: (_expression, callback) => {
        run = callback;
        return { destroy() {}, getNextRun: () => next };
      },
    },
  });
  void adapter.start(async () => { throw new Error("offline"); });
  await new Promise((resolve) => setImmediate(resolve));
  await adapter.addCronjob({ name: "Briefing", cronExpression: "0 9 * * *", prompt: "Prepara il briefing" });

  assert.deepEqual((await adapter.homeItems({ userId: "thomas" })).map(({ kind, title, at }) => [kind, title, at]), [
    ["scheduled", "Briefing", next.toISOString()],
  ]);
  assert.deepEqual(await adapter.homeItems({ userId: "altro" }), []);

  await run();
  const failed = (await adapter.homeItems({ userId: "thomas" })).find(({ kind }) => kind === "news");
  assert.equal(failed.title, "Briefing non riuscito");
  assert.equal(failed.detail, "offline");

  await adapter.stop();
  provider.close();
});

test("a change keeps the other fields, reschedules only an active job and refuses a taken name", async () => {
  const { adapter, callbacks, provider } = fixture();
  const listening = adapter.start(async () => undefined);
  await new Promise((resolve) => setImmediate(resolve));
  await adapter.addCronjob({ name: "daily", cronExpression: "0 9 * * *", prompt: "Say hello" });
  await adapter.addCronjob({ name: "weekly", cronExpression: "0 9 * * 1", prompt: "Say bye" });

  const input = { action: "update", idOrName: "daily", name: null, cronExpression: "0 7 * * *", prompt: null, timezone: null, preferredOutputChannel: null };
  const { data: { job } } = await adapter.execute(input, { callId: "test", userId: "thomas" });
  assert.deepEqual([job.name, job.cronExpression, job.prompt, job.preferredOutputChannel], ["daily", "0 7 * * *", "Say hello", "telegram"]);
  assert.equal(callbacks.length, 3);

  await adapter.suspendCronjob("daily");
  const { actions } = await adapter.microfrontendData();
  const { jobs } = await actions.update(job.id, { prompt: "Say good morning" });
  assert.deepEqual([jobs[0].prompt, jobs[0].status], ["Say good morning", "suspended"]);
  assert.equal(callbacks.length, 3);

  await assert.rejects(actions.update(job.id, { name: "Weekly" }), /unique/);
  await assert.rejects(actions.update(job.id, { cronExpression: "never" }), /cron/i);
  await assert.rejects(actions.update("missing", { name: "x" }), /not found/);

  await adapter.stop();
  await listening;
  await provider.close();
});
