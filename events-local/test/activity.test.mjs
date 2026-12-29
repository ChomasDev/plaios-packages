import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { LocalEventBus } from "@plaios/events-local";
import LocalEventsPage from "@plaios/events-local/web/events";

const component = {
  id: "events-local.events",
  instanceId: "events:main",
  kind: "events",
  config: {},
};

function render(data) {
  return renderToStaticMarkup(createElement(LocalEventsPage, { component, data }));
}

test("the bridge and Main share only owner-safe metadata and delivery counts", async (t) => {
  const bus = new LocalEventBus({ ownerId: "alice" });
  t.after(() => bus.close());
  const view = bus.scope("context:work");
  const dashboard = bus.microfrontendData();
  assert.match(render(dashboard), /Nessun evento/);
  assert.deepEqual(Object.keys(dashboard.queries), ["refresh"]);

  view.subscribe("*", () => { throw new Error("private message"); });
  await view.publish({ type: "private.bob", userId: "bob", data: { details: "other" } });
  await view.publish({
    type: "work.ready",
    userId: "alice",
    correlationId: "private-run",
    data: { text: "private message", summary: "untrusted", token: "secret" },
  });

  const fresh = await dashboard.queries.refresh({ userId: "bob" });
  assert.equal(fresh.published, 1);
  assert.equal(fresh.failed, 1);
  assert.equal(fresh.recent.length, 1);
  assert.deepEqual(Object.keys(fresh.recent[0]).sort(), [
    "at", "delivered", "failed", "id", "pending", "source", "type",
  ]);
  assert.equal(dashboard.published, 0);

  fresh.recent[0].source = "malicious";
  const data = bus.microfrontendData();
  const summary = await bus.mainSummary({ userId: "alice" });
  const html = render(data);
  assert.match(html, /context:work/);
  assert.match(html, /work.ready/);
  assert.match(html, /1 errore/);
  assert.match(html, /Aggiorna/);
  assert.match(html, /Mostra solo gli errori/);
  assert.match(html, /aria-label="Registro degli eventi"/);
  assert.doesNotMatch(html, /No subscribers|Show failures only|Successful deliveries/);
  assert.equal(summary.items[0].title, "work.ready");
  assert.deepEqual(summary.metrics.map((metric) => metric.value), [1, 0, 1]);
  assert.doesNotMatch(JSON.stringify({ html, data, summary }), /alice|bob|private|malicious|untrusted|secret/);

  const denied = await bus.mainSummary({ userId: "bob" });
  assert.deepEqual(denied.items, []);
  assert.deepEqual(denied.metrics, []);
  await assert.rejects(bus.mainSummary({ userId: "alice", signal: AbortSignal.abort() }), {
    name: "AbortError",
  });
});

test("without an owner only runtime-wide events can enter the activity log", async (t) => {
  const bus = new LocalEventBus();
  t.after(() => bus.close());
  await bus.publish({ type: "secret", userId: "alice" });
  await bus.publish({ type: "online" });

  const data = bus.microfrontendData();
  const summary = await bus.mainSummary({ userId: "alice" });
  assert.equal(data.published, 1);
  assert.deepEqual(data.recent.map((row) => row.type), ["online"]);
  assert.deepEqual(summary.items.map((row) => row.title), ["online"]);
  assert.match(render(data), /Nessun destinatario/);
  assert.match(render(undefined), /Attività non disponibile/);
});

test("bounded history is newest first while counts cover all visible events since startup", async (t) => {
  const bus = new LocalEventBus({ ownerId: "alice" });
  t.after(() => bus.close());
  bus.subscribe("*", () => {});

  for (let i = 0; i < 104; i++) {
    await bus.publish({ type: `test.${i}`, userId: "alice" });
  }

  await bus.publish({ type: "foreign", userId: "bob" });
  const data = bus.microfrontendData();
  const summary = await bus.mainSummary({ userId: "alice" });
  assert.equal(data.published, 104);
  assert.equal(data.delivered, 104);
  assert.equal(data.recent.length, 100);
  assert.equal(data.recent.at(-1).type, "test.4");
  assert.equal(summary.status, "ok");
  assert.deepEqual(summary.items.map((item) => item.title), [
    "test.103", "test.102", "test.101", "test.100", "test.99",
  ]);
});
