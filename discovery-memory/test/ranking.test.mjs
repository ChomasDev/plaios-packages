import assert from "node:assert/strict";
import test from "node:test";

import { InMemoryCapabilityDiscovery } from "../dist/src/index.js";

function tool(id, options = {}) {
  return {
    manifest: {
      id,
      name: id.replaceAll(".", "_"),
      description: "",
      inputSchema: { type: "object" },
      ...options,
    },
  };
}

test("ranks Italian and English requests against the same manifests", async () => {
  const discovery = new InMemoryCapabilityDiscovery();
  const catalog = [
    tool("help.docs", { description: "Read a guide to shopping lists, weather or lights" }),
    tool("home.devices", { tags: ["lights"] }),
    tool("shopping.lists"),
    tool("weather.forecast"),
    tool("calendar.events"),
    tool("foto.salva"),
  ];

  for (const entry of catalog) await discovery.register(entry);

  for (const [text, expected] of [
    ["Che meteo farà domani?", "weather.forecast"],
    ["Lista della spesa", "shopping.lists"],
    ["Which lights are on?", "home.devices"],
    ["Spegni le luci", "home.devices"],
    ["Cosa c'è nel calendario?", "calendar.events"],
    ["Send the photo", "foto.salva"],
  ]) {
    const matches = await discovery.discover({ text, limit: 1 });
    assert.deepEqual(matches.map(({ id }) => id), [expected], text);
  }
});

test("keeps literal tag filters, current versions, exact words and stable ranking", async () => {
  const discovery = new InMemoryCapabilityDiscovery();
  const old = tool("office", { tags: ["lights"], version: "1" });
  const latest = tool("office", { tags: ["caffè", "local"], version: "2" });

  await discovery.register(old);
  await discovery.register(latest);
  await discovery.register(tool("another", { tags: ["caffè", "local"] }));

  assert.equal(await discovery.get("office", "1"), old);
  assert.equal(await discovery.get("office"), latest);
  assert.deepEqual(await discovery.discover({ text: "luci" }), []);
  assert.deepEqual(await discovery.discover({ text: "caff" }), []);
  assert.deepEqual(await discovery.discover({ text: "il e le di per" }), []);
  assert.deepEqual(await discovery.discover({ text: "caffè", tags: ["local", "cafe"] }), []);

  const result = await discovery.discover({ text: "CAFFE", tags: ["LOCAL"] });
  assert.deepEqual(result.map(({ id }) => id), ["office", "another"]);

  await discovery.register(tool("office", { tags: ["mail"], version: "2" }));
  assert.deepEqual((await discovery.discover({ text: "caffè" })).map(({ id }) => id), ["another"]);
  assert.equal(discovery.microfrontendData().versionCount, 3);
});

test("indexes example requests and field names without serializing schemas for each search", async () => {
  const discovery = new InMemoryCapabilityDiscovery();
  let serialized = 0;
  const entry = tool("data.lookup", {
    examples: [{ request: "Trova fatture" }],
    inputSchema: {
      type: "object",
      properties: { invoice_number: { type: "string" } },
      toJSON() {
        serialized++;
        return {};
      },
    },
  });

  await discovery.register(entry);

  for (const text of ["invoice", "fatture", "invoice"]) {
    assert.equal((await discovery.discover({ text }))[0]?.id, "data.lookup");
  }

  assert.equal(serialized, 0);
});

test("keeps action names searchable while separating lists, reminders and current news", async () => {
  const discovery = new InMemoryCapabilityDiscovery();

  await discovery.register(tool("task.manager"));
  await discovery.register(tool("calendar.reminders"));
  await discovery.register(tool("web.search", { tags: ["news"] }));
  await discovery.register(tool("process.control", {
    inputSchema: {
      type: "object",
      properties: { action: { type: "string", enum: ["inspect", "restart_engine"] } },
    },
  }));

  for (const [text, id] of [
    ["Promemoria", "calendar.reminders"],
    ["Ultime notizie", "web.search"],
    ["restart engine", "process.control"],
  ]) {
    const matches = await discovery.discover({ text });
    assert.deepEqual(matches.map((item) => item.id), [id]);
  }
});
