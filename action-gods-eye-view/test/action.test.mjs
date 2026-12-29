import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  GodsEyeViewCapability,
  buildGodsEyeViewUrl,
  inferLayer,
  inferLocation,
  inferMapStack,
} from "../dist/src/index.js";

const context = { runId: "run-1", callId: "call-1", startedAt: new Date() };
const env = { get: () => undefined };
const view = { query: "Treviso", location: "Treviso", layer: "flights", deviceId: null };

test("the compiled server can resolve the bundled app without loading its providers", () => {
  const require = createRequire(new URL("../dist/src/server.js", import.meta.url));

  for (const path of [
    "package.json",
    "build/vite.js",
    "server/providers/local.js",
    "server/standalone/api-not-found.js",
  ]) {
    const expected = new URL(`../vendor/gods-eye-view/${path}`, import.meta.url);

    assert.equal(require.resolve(`#vendor/${path}`), fileURLToPath(expected));
  }
});

test("builds a God's Eye View v2 camera share link", () => {
  const url = new URL(buildGodsEyeViewUrl({
    baseUrl: "http://localhost:4173",
    coordinates: { latitude: 45.6669, longitude: 12.243 },
    layer: "cameras",
  }));
  const params = new URLSearchParams(url.hash.slice(1));
  assert.equal(url.origin, "http://localhost:4173");
  assert.equal(params.get("v"), "2");
  assert.equal(params.get("lat"), "45.6669");
  assert.equal(params.get("lon"), "12.2430");
  assert.equal(params.get("l"), "c");
});

test("adds the optional Mapbox stack to share links", () => {
  const url = new URL(buildGodsEyeViewUrl({
    baseUrl: "http://localhost:4173",
    mapStack: "mapbox",
  }));
  assert.equal(new URLSearchParams(url.hash.slice(1)).get("map"), "mapbox");
  assert.equal(inferMapStack("Use the Mapbox satellite view"), "mapbox");
});

test("infers camera layer and location from natural language", () => {
  assert.equal(inferLayer("Give me all the cameras at Treviso"), "cameras");
  assert.equal(inferLocation("Give me all the cameras at Treviso"), "Treviso");
  assert.equal(inferLayer("Mostrami i voli sopra Venezia"), "flights");
  assert.equal(inferLocation("Mostrami i voli sopra Venezia"), "Venezia");
});

test("opens the Treviso view and honestly reports upstream CCTV coverage", async () => {
  let openedUrl = "";
  const action = new GodsEyeViewCapability({
    env,
    urlOpener: async (url) => {
      openedUrl = url;
      return { opened: true, deviceId: "mac-studio" };
    },
  });
  const result = await action.execute({
    query: "Give me all the cameras at Treviso",
    location: "Treviso",
    layer: "cameras",
    deviceId: null,
  }, context);
  assert.equal(result.success, true);
  if (!result.success) return;
  assert.equal(result.data.opened, true);
  assert.equal(result.data.deviceId, "mac-studio");
  assert.match(openedUrl, /lat=45.6669/);
  assert.match(result.data.coverageNotice, /does not currently list this area/i);
});

test("opens a URL with the configured SSH device and exposes only dashboard fields", async () => {
  const calls = [];
  const action = new GodsEyeViewCapability({
    env,
    bundledServer: false,
    launchMode: "ssh",
    defaultDeviceId: "Studio",
    devices: [
      { id: "mac", name: "Studio", host: "studio.invalid", user: "test", os: "mac", privateKey: "test-key" },
      { id: "pc", name: "PC", host: "pc.invalid", user: "test", os: "linux", privateKeyPath: "/tmp/test-key" },
    ],
    timeoutMs: 2345,
    maxOutputBytes: 4096,
    ssh: async (request) => {
      calls.push(request);
      return { stdout: "", stderr: "", code: 0 };
    },
  });

  const dashboard = await action.microfrontendData();
  const first = await dashboard.actions.open(view);
  const second = await action.execute({ ...view, deviceId: "pc" }, context);

  assert.deepEqual(dashboard.pairedDevices, [
    { id: "mac", name: "Studio", os: "macos" },
    { id: "pc", name: "PC", os: "linux" },
  ]);
  assert.equal(first.opened, true);
  assert.equal(first.deviceId, "mac");
  assert.equal(second.data.deviceId, "pc");
  assert.equal(calls[0].command, `open '${first.url}'`);
  assert.equal(calls[1].command, `xdg-open '${second.data.url}' || true`);
  assert.equal(calls[0].timeoutMs, 2345);
  assert.equal(calls[0].maxOutputBytes, 4096);
});

test("a remote failure keeps the embedded view available without opening a local browser", async () => {
  const calls = [];
  const action = new GodsEyeViewCapability({
    env,
    bundledServer: false,
    launchMode: "ssh",
    devices: "ignored by an injected client",
    remote: {
      listDevices: () => [{ id: "mac", name: "Studio", os: "macos", privateKey: "hidden" }],
      async execute(input, executionContext) {
        calls.push({ input, executionContext });
        return { success: false, error: { code: "OFFLINE", message: "Mac offline" } };
      },
    },
  });

  const result = await action.execute({ ...view, deviceId: "mac" }, context);
  await action.execute({ ...view, openOnMac: false }, context);
  const dashboard = await action.microfrontendData();

  assert.equal(result.data.opened, false);
  assert.match(result.data.summary, /Mac offline/);
  assert.deepEqual(dashboard.pairedDevices, [{ id: "mac", name: "Studio", os: "macos" }]);
  assert.equal((await dashboard.actions.sync(0)).commands.length, 2);
  assert.deepEqual(calls, [{
    input: { action: "open_url", deviceId: "mac", command: result.data.url, text: result.data.url },
    executionContext: context,
  }]);
});

test("stores the same trigger independently for each host owner through Memory.remember", async () => {
  const entries = new Map();
  const memory = {
    async remember(entry) { entries.set(entry.id, entry); },
    async upsertNode() { assert.fail("Storage-specific methods are outside the memory contract"); },
  };

  for (const ownerId of ["one:primary", "two", "one:primary"]) {
    const action = new GodsEyeViewCapability({ env, memory, ownerId, launchMode: "link" });
    const dashboard = await action.microfrontendData();
    assert.equal(dashboard.protocolReady, true);
    const entry = entries.get(`protocol:${encodeURIComponent(ownerId)}:occhio-di-dio`);
    assert.equal(entry.userId, ownerId);
    assert.equal(entry.kind, "procedural");
    assert.equal(entry.metadata.trigger, "occhio di dio");
    assert.equal(entry.metadata.capabilityId, "gods-eye-view.open");
    assert.equal(entry.metadata.entities[0].name, "occhio di dio");
  }

  assert.equal(entries.size, 2);
});

test("without an identified owner, a trigger or storage, the dashboard reports no saved protocol", async () => {
  let writes = 0;
  const memory = { async remember() { writes++; } };

  for (const options of [
    ...[undefined, "guest", "anonymous", "unknown", "plaios-session:test"].map((ownerId) => ({ ownerId, memory })),
    { ownerId: "owner", protocolTrigger: "  ", memory },
    { ownerId: "owner" },
    { ownerId: "owner", memory: { async remember() { throw new Error("offline"); } } },
  ]) {
    const action = new GodsEyeViewCapability({ env, ...options, launchMode: "link" });
    assert.equal((await action.microfrontendData()).protocolReady, false);
  }

  assert.equal(writes, 0);
});

test("queues native globe commands for the embedded AI bridge", async () => {
  const action = new GodsEyeViewCapability({
    env,
    launchMode: "link",
  });
  const result = await action.execute({
    query: "Show flights over Treviso in thermal style",
    location: "Treviso",
    layer: "flights",
    deviceId: null,
    openOnMac: false,
  }, context);
  assert.equal(result.success, true);
  const dashboard = await action.microfrontendData();
  const sync = await dashboard.actions.sync(0);
  assert.equal(sync.commands.length, 1);
  assert.deepEqual(sync.commands[0].commands.map((command) => command.name), [
    "fly_to_location",
    "set_layer_visibility",
    "set_visual_style",
  ]);
});
