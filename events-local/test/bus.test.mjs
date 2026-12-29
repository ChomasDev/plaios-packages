import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { LocalEventBus } from "@plaios/events-local";

function runtime(t) {
  const bus = new LocalEventBus();
  t.after(() => bus.close());

  return bus;
}

test("sources are bound to their views, with exact and audit subscriptions per runtime", async (t) => {
  const bus = runtime(t);
  const producer = bus.scope("input:jobs");
  const observer = bus.scope("context:status");
  const exact = [];
  const audit = [];
  const other = [];
  observer.subscribe("job.done", (event) => exact.push(event));
  observer.subscribe("*", (event) => audit.push(event));
  runtime(t).scope("context:status").subscribe("*", (event) => other.push(event));

  assert.deepEqual(Object.keys(producer).sort(), ["publish", "subscribe"]);
  assert.ok(Object.isFrozen(producer));
  await Promise.all([
    producer.publish.call(observer, { type: "job.done", userId: "alice", correlationId: "run:1" }),
    observer.publish({ type: "job.done.more" }),
    bus.publish({ type: "Job.done" }),
  ]);

  assert.deepEqual(other, []);
  assert.deepEqual(exact, [audit[0]]);
  assert.deepEqual(audit.map((event) => event.source), ["input:jobs", "context:status", "events:main"]);
  assert.equal(new Set(audit.map((event) => event.id)).size, 3);
  assert.equal(exact[0].userId, "alice");
  assert.equal(exact[0].correlationId, "run:1");
  assert.deepEqual(exact[0].data, {});

  for (const { id, at } of audit) {
    assert.match(id, /^[a-f\d-]{36}$/);
    assert.equal(new Date(at).toISOString(), at);
  }
});

test("each registration owns its unsubscribe and recipients are captured at publish", async (t) => {
  const bus = runtime(t);
  const calls = [];

  function handler(event) {
    calls.push([this, event.type]);
  }

  const first = bus.scope("a").subscribe("ready", handler);
  const second = bus.scope("b").subscribe("ready", handler);
  const pending = bus.publish({ type: "ready" });
  const late = bus.subscribe("*", handler);
  first();
  first();
  await pending;
  assert.deepEqual(calls, [[undefined, "ready"]]);

  await bus.publish({ type: "ready" });
  assert.equal(calls.length, 3);
  second();
  late();
  await bus.publish({ type: "ready" });
  assert.equal(calls.length, 3);
  assert.equal(bus.microfrontendData().recent[0].pending, 0);
});

test("each handler gets a separate deep copy captured before publish returns", async (t) => {
  const bus = runtime(t);
  const input = {
    type: "job.updated",
    data: { jobs: [{ done: false, values: [null, 1, "two"] }] },
  };
  let observed;
  bus.subscribe("*", (event) => {
    event.source = "spoof";
    event.data.jobs[0].values.pop();
  });
  bus.subscribe("job.updated", (event) => { observed = event; });

  const pending = bus.publish(input);
  input.data.jobs[0].done = true;
  await pending;

  assert.equal(observed.source, "events:main");
  assert.deepEqual(observed.data.jobs, [{ done: false, values: [null, 1, "two"] }]);
  assert.deepEqual(input.data.jobs[0].values, [null, 1, "two"]);
  assert.equal(bus.microfrontendData().recent[0].source, "events:main");
});

test("a slow or failing subscriber does not block siblings or expose errors", { timeout: 2_000 }, async (t) => {
  const bus = runtime(t);
  const started = Promise.withResolvers();
  const finish = Promise.withResolvers();
  bus.subscribe("check", () => { throw new Error("private message"); });
  bus.subscribe("*", async () => { await finish.promise; throw "private detail"; });
  bus.subscribe("check", () => started.resolve());

  const pending = bus.publish({ type: "check" });
  await started.promise;
  await setImmediate();
  assert.equal(bus.microfrontendData().recent[0].pending, 1);
  finish.resolve();
  await pending;

  const activity = bus.microfrontendData();
  const summary = await bus.mainSummary({ userId: "owner" });
  assert.equal(activity.delivered, 1);
  assert.equal(activity.failed, 2);
  assert.equal(activity.recent[0].pending, 0);
  assert.equal(summary.status, "attention");
  assert.equal(summary.items[0].status, "1 delivered, 2 failed");
  assert.doesNotMatch(JSON.stringify({ activity, summary }), /private/);
});

test("nested publications can be awaited and cannot change their parent's source", { timeout: 2_000 }, async (t) => {
  const bus = runtime(t);
  const start = bus.scope("input:jobs");
  const finish = bus.scope("action:jobs");
  const order = [];
  finish.subscribe("start", async () => {
    await finish.publish({ type: "done" });
    order.push("returned");
  });
  start.subscribe("*", (event) => order.push(event.source));

  await start.publish({ type: "start" });

  assert.deepEqual(order, ["input:jobs", "action:jobs", "returned"]);
  assert.deepEqual(bus.microfrontendData().recent.map((row) => row.type), ["done", "start"]);
});

test("depth and total publication limits follow async descendants, never unrelated roots", { timeout: 2_000 }, async (t) => {
  const bus = runtime(t);
  bus.subscribe("loop", async () => {
    await Promise.resolve();
    await bus.scope("child").publish({ type: "loop" });
  });

  await Promise.all([bus.publish({ type: "loop" }), bus.publish({ type: "loop" })]);
  assert.equal(bus.microfrontendData().published, 16);
  assert.equal(bus.microfrontendData().failed, 2);

  let outcomes;
  bus.subscribe("fanout", async () => {
    outcomes = await Promise.allSettled(
      Array.from({ length: 130 }, () => bus.publish({ type: "child" })),
    );
  });
  await bus.publish({ type: "fanout" });
  const rejected = outcomes.filter((entry) => entry.status === "rejected");
  assert.equal(rejected.length, 3);
  assert.ok(rejected.every((entry) => entry.reason.code === "EVENT_CHAIN_LIMIT"));
  await bus.publish({ type: "next" });
  assert.equal(bus.microfrontendData().recent[0].type, "next");
});

test("close clears subscriptions and history, skips queued work and invalidates old views", async (t) => {
  const bus = runtime(t);
  const view = bus.scope("input:jobs");
  const started = Promise.withResolvers();
  const finish = Promise.withResolvers();
  const calls = [];
  const off = view.subscribe("*", async (event) => {
    calls.push(event.type);
    started.resolve();
    await finish.promise;
  });
  const inFlight = view.publish({ type: "running" });
  await started.promise;
  assert.equal((await bus.mainSummary({ userId: "owner" })).status, "busy");
  const { queries } = bus.microfrontendData();
  const queued = view.publish({ type: "queued" });
  await bus.close();
  await bus.close();
  finish.resolve();
  await Promise.all([queued, inFlight]);
  off();

  assert.throws(() => bus.scope("new"), { code: "EVENT_CLOSED" });
  assert.throws(() => view.subscribe("*", () => {}), { code: "EVENT_CLOSED" });
  await assert.rejects(view.publish({ type: "new" }), { code: "EVENT_CLOSED" });
  assert.deepEqual(await queries.refresh(), { published: 0, delivered: 0, failed: 0, recent: [] });
  await runtime(t).scope("input:jobs").publish({ type: "new" });
  assert.deepEqual(calls, ["running"]);
});
