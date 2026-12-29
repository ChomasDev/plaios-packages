import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { registerHooks } from "node:module";
import test from "node:test";
import { GodsEyeViewCapability } from "../dist/src/index.js";
import { BundledGodsEyeViewServer } from "../dist/src/server.js";

async function loopback() {
  const listener = createServer();
  listener.listen(0, "127.0.0.1");
  await once(listener, "listening");

  return {
    baseUrl: "http://127.0.0.1:" + listener.address().port,
    release: () => new Promise((resolve) => listener.close(resolve)),
  };
}

function sentinelEnvironment(t) {
  const previous = new Map();
  const keys = [
    "OPENAI_API_KEY",
    "GOOGLE_MAPS_API_KEY",
    "GOOGLE_MAPS_SERVER_API_KEY",
    "CESIUM_ION_TOKEN",
    "MAPBOX_ACCESS_TOKEN",
    "TOMTOM_API_KEY",
    "VITE_HOST_VALUE",
    "NODE_ENV",
  ];

  for (const name of keys) {
    previous.set(name, process.env[name]);
    process.env[name] = "ambient-sentinel-" + name;
  }

  t.after(() => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  return () => {
    for (const name of keys) assert.equal(process.env[name], "ambient-sentinel-" + name);
  };
}

async function request(baseUrl, route, options) {
  return fetch(baseUrl + route, {
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
    ...options,
  });
}

test("the Mapbox runtime never resolves the standalone Cesium build plugin", async (t) => {
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      assert.notEqual(specifier, "vite-plugin-cesium");

      return next(specifier, context);
    },
  });
  t.after(() => hooks.deregister());

  const { createBrowserViteConfig } = await import("#vendor/build/vite.js");
  const config = createBrowserViteConfig({ embedded: true });

  assert.deepEqual(config.plugins.map(({ name }) => name), ["application-component-templates"]);
});

test("the embedded server rejects non-loopback, credentialed and TLS bindings", async () => {
  for (const baseUrl of [
    "http://0.0.0.0:4173",
    "http://example.invalid:4173",
    "http://user:password@localhost:4173",
    "https://127.0.0.1:4173",
  ]) {
    const server = new BundledGodsEyeViewServer({ baseUrl });
    await assert.rejects(server.ensureStarted(), /loopback/);
    await server.close();
  }
});

test("real Vite isolates providers and client definitions, keeps host signals untouched and restarts", async (t) => {
  const checkEnvironment = sentinelEnvironment(t);
  const signals = process.listeners("SIGTERM");
  const { baseUrl, release } = await loopback();
  await release();

  const server = new BundledGodsEyeViewServer({
    baseUrl,
    mapboxAccessToken: "pk.explicit-public",
    mapboxStyle: "demo/explicit",
  });
  t.after(() => server.close());

  await Promise.all([server.ensureStarted(), server.ensureStarted()]);
  checkEnvironment();
  assert.deepEqual(process.listeners("SIGTERM"), signals);
  assert.equal(server.ready, true);

  const html = await request(baseUrl, "/");
  assert.equal(html.status, 200);
  const markup = await html.text();
  assert.match(markup, /src\/main\.js/);
  assert.doesNotMatch(markup, /cesium\/Widgets\/widgets\.css/);

  const entry = await request(baseUrl, "/src/main.js");
  assert.equal(entry.status, 200);
  const code = await entry.text();
  assert.match(code, /pk\.explicit-public/);
  assert.match(code, /demo\/explicit/);
  assert.doesNotMatch(code, /ambient-sentinel/);
  assert.equal((await request(baseUrl, "/src/mapboxAgentApp.js")).status, 200);

  // The keyless branches return before parsing. Bad input prevents provider calls even on regression.
  const places = await request(baseUrl, "/api/google/nearby-places");
  assert.equal((await places.json()).configured, false);
  const traffic = await request(baseUrl, "/api/tomtom/status");
  assert.equal((await traffic.json()).hasKey, false);
  const hud = await request(baseUrl, "/api/openai/hud-summary", { method: "POST", body: "{" });
  assert.equal((await hud.json()).configured, false);

  assert.equal((await request(baseUrl, "/api/setup/status")).status, 404);

  for (const route of ["/api/setup/keys", "/api/realtime/debug-log"]) {
    assert.equal((await request(baseUrl, route, { method: "POST", body: "{}" })).status, 404);
  }

  const external = await request(baseUrl, "/api/google/nearby-places", {
    headers: { Origin: "https://example.invalid" },
  });
  assert.equal(external.status, 403);

  await Promise.all([server.close(), server.close()]);
  assert.equal(server.ready, false);
  await assert.rejects(request(baseUrl, "/"));
  await server.ensureStarted();
  assert.equal((await request(baseUrl, "/")).status, 200);
  await server.close();
  checkEnvironment();
  assert.deepEqual(process.listeners("SIGTERM"), signals);
});

test("a busy port never launches a different service and the next dashboard can recover", async (t) => {
  const checkEnvironment = sentinelEnvironment(t);
  const { baseUrl, release } = await loopback();
  t.after(release);
  const action = new GodsEyeViewCapability({
    env: { get: () => undefined },
    baseUrl,
    openAiApiKey: "private-explicit-openai",
    googleMapsApiKey: "private-explicit-google",
    cesiumIonToken: "private-explicit-cesium",
    mapboxAccessToken: "pk.demo",
  });
  t.after(() => action.close());

  const failed = await action.microfrontendData();
  assert.equal(failed.serverReady, false);
  assert.doesNotMatch(JSON.stringify(failed), /ambient-sentinel|private-explicit|\/Users\//);

  const result = await action.execute({ query: "Treviso", location: "Treviso", openOnMac: false }, {});
  assert.equal(result.error?.code, "BUNDLED_SERVER_UNAVAILABLE");
  assert.deepEqual((await failed.actions.sync(0)).commands, []);
  await release();

  const dashboard = await action.microfrontendData();
  assert.equal(dashboard.serverReady, true);
  assert.equal(dashboard.serverError, null);
  const places = await request(baseUrl, "/api/google/nearby-places");
  assert.equal(places.status, 400);
  const hud = await request(baseUrl, "/api/openai/hud-summary", { method: "POST", body: "{" });
  assert.equal(hud.status, 502);

  const script = await request(baseUrl, "/src/main.js");
  assert.equal(script.status, 200);
  assert.doesNotMatch(await script.text(), /ambient-sentinel|private-explicit/);
  assert.doesNotMatch(JSON.stringify(dashboard), /ambient-sentinel|private-explicit/);
  checkEnvironment();

  await action.close();
  assert.equal((await dashboard.actions.sync(0)).serverReady, false);
  assert.equal((await action.microfrontendData()).serverReady, true);
  await action.close();
  checkEnvironment();
});

test("embedded Realtime takes only its instance key and never registers conversation logging", async (t) => {
  const checkEnvironment = sentinelEnvironment(t);
  const { localProviderPlugins } = await import("#vendor/server/providers/local.js");
  const calls = [];
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    calls.push(init.headers.Authorization);

    return Response.json({ value: "temporary" });
  });

  async function token(embedded) {
    const providers = localProviderPlugins({ embedded });
    const realtime = providers.find(({ name }) => name === "openai-realtime-proxy");
    const handlers = new Map();
    realtime.configureServer({ middlewares: { use: (path, handler) => handlers.set(path, handler) } });

    assert.equal(handlers.has("/api/realtime/debug-log"), false);
    assert.equal(providers.some(({ name }) => name === "gev-key-setup"), false);

    const response = {
      setHeader() {},
      end(body) { this.body = body; },
    };
    await handlers.get("/api/realtime/token")({ method: "GET", headers: {}, url: "/" }, response);
    assert.doesNotMatch(response.body, /ambient-sentinel|private-explicit/);

    return response.statusCode;
  }

  assert.equal(await token({}), 503);
  assert.equal(await token({ openAiApiKey: "private-explicit" }), 200);
  assert.equal(await token({}), 503);
  assert.deepEqual(calls, ["Bearer private-explicit"]);
  checkEnvironment();
});
