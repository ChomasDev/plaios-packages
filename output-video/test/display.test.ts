import assert from "node:assert/strict";
import { request } from "node:http";
import test, { type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { DisplayContent } from "@plaios/core/domain";
import { SQLiteDatabaseProvider } from "@plaios/sqlite";
import { VideoOutput, type DisplayBinding, type VideoOutputOptions } from "../dist/src/index.js";

const ownerId = "owner";
const phone = { name: "Telefono", channel: "voice-live", device: "rayban-meta", shared: false };
const shared = { name: "Salotto", channel: "voice-live", room: "salotto", shared: true };
const origin = {
  userId: ownerId,
  channel: "voice-live",
  device: "rayban-meta",
  room: "salotto",
  originalText: "Fammi vedere la lista",
};
const content: DisplayContent = { kind: "text", title: "Viaggio", body: "Partenza riservata alle 8" };
const context = {
  runId: "r1",
  callId: "c1",
  userId: ownerId,
  startedAt: new Date(),
  metadata: origin,
};

function setup(t: TestContext, options: Partial<VideoOutputOptions> = {}) {
  const provider = new SQLiteDatabaseProvider({ databasePath: ":memory:" });
  const database = provider.scope("display_tests");
  const config = { database, ownerId, port: 0, ackTimeoutMs: 1200, ...options };
  const servers: VideoOutput[] = [];

  t.after(async () => {
    await Promise.all(servers.map((server) => server.close()));
    await provider.close();
  });

  async function start(overrides: Partial<VideoOutputOptions> = {}) {
    const output = new VideoOutput({ ...config, ...overrides });
    servers.push(output);
    await output.open();

    const data = await output.microfrontendData();
    const url = data.receiverUrl;

    function api(path: string, token?: string, body?: unknown, signal?: AbortSignal) {
      return fetch(new URL("/api/" + path, url), {
        method: body === undefined ? "GET" : "POST",
        headers: {
          ...(token ? { Authorization: "Bearer " + token } : {}),
          ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        },
        body: JSON.stringify(body),
        signal: signal ?? AbortSignal.timeout(3000),
      });
    }

    async function pair(binding: DisplayBinding = phone) {
      const { code } = await data.actions!.issueCode(binding);
      const response = await api("pair", undefined, { code });
      assert.equal(response.status, 200);

      return response.json() as Promise<{ displayId: string; token: string; name: string }>;
    }

    return { output, data, url, api, pair };
  }

  return { database, config, start };
}

test("is a companion, serves only its receiver and locks media down by origin", async (t) => {
  const { start } = setup(t, { allowedMediaOrigins: "https://cdn.example.test" });
  const { output, url } = await start();

  await output.open();
  assert.equal(output.companion, true);
  assert.equal(output.channel, "video");
  assert.equal(output.manifest.id, "video.present");
  assert.equal(output.manifest.name, "show_on_screen");
  assert.deepEqual(Object.keys(output.manifest.inputSchema.properties!), ["content"]);
  await assert.rejects(output.write("cannot route without an origin"));

  for (const [file, type] of [
    ["/", "text/html"],
    ["/receiver.js", "javascript"],
    ["/receiver.css", "text/css"],
    ["/manifest.webmanifest", "manifest+json"],
    ["/icon-192.png", "image/png"],
    ["/icon-512.png", "image/png"],
  ]) {
    const response = await fetch(new URL(file, url));
    assert.equal(response.status, 200);
    assert.ok(response.headers.get("content-type")?.includes(type));
    const csp = response.headers.get("content-security-policy") ?? "";
    assert.match(csp, /connect-src 'self' https:\/\/cdn\.example\.test;/);
    assert.match(csp, /img-src 'self' blob:/);
    assert.match(csp, /media-src blob:/);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.doesNotMatch(csp, /unsafe|data:/);

    await response.arrayBuffer();
  }

  for (const path of ["/%2e%2e%2fpackage.json", "/src/index.ts", "/receiver.js?token=bad", "//index.html"]) {
    const status = await new Promise((resolve, reject) => {
      request(url, { path }, (response) => {
        response.resume();
        resolve(response.statusCode);
      }).on("error", reject).end();
    });
    assert.equal(status, 404, path);
  }

  const crossSite = await fetch(url, { headers: { Origin: "https://different.example.test" } });
  assert.equal(crossSite.status, 403);
});

test("rejects unsafe settings and accepts an HTTPS public origin behind a private proxy", async (t) => {
  const { config, start } = setup(t);

  for (const override of [
    { host: "0.0.0.0" },
    { host: "example.com" },
    { host: "8.8.8.8" },
    { port: -1 },
    { ttlSeconds: 0 },
    { ackTimeoutMs: 100_000 },
    { publicUrl: "http://example.test" },
    { publicUrl: "https://user:password@example.test" },
    { allowedMediaOrigins: "https://example.test/path" },
    { allowedMediaOrigins: "https://example.test:8443" },
    { allowedMediaOrigins: "https://*.example.test" },
    { allowedMediaOrigins: "https://example.test;script-src" },
    { allowedMediaOrigins: "https://example.test, http://other.example.test" },
  ]) {
    assert.throws(() => new VideoOutput({ ...config, ...override }));
  }

  const { data } = await start({ publicUrl: "https://display.example.test:8443/" });
  assert.equal(new URL(data.receiverUrl).origin, "https://display.example.test:8443");
});

test("owner pairing uses a one-time eight digit code, rejects double redemption and stores only a digest", async (t) => {
  const published: unknown[] = [];
  const { start, database } = setup(t, {
    events: {
      async publish(event) { published.push(event); },
      subscribe() { return () => {}; },
    },
  });
  const { api, data, output } = await start();
  const issued = await data.actions!.issueCode(phone);

  assert.match(issued.code, /^\d{8}$/);
  assert.ok(Date.parse(issued.expiresAt) - Date.now() <= 300_000);
  assert.ok(!JSON.stringify(await output.microfrontendData()).includes(issued.code));

  const attempts = await Promise.all([1, 2].map(() => api("pair", undefined, { code: issued.code })));
  assert.deepEqual(attempts.map(({ status }) => status).sort(), [200, 401]);

  const result = await attempts.find((response) => response.ok)!.json();
  assert.deepEqual(Object.keys(result).sort(), ["displayId", "name", "token"]);
  assert.equal(result.name, phone.name);
  assert.match(result.token, /^[A-Za-z0-9_-]{43}$/);

  const delivery = output.present(content, origin, { shared: false });
  const frame = await (await api("frame", result.token)).json();
  assert.equal((await api("ack", result.token, { id: frame.id })).status, 204);
  assert.deepEqual(await delivery, { delivered: true });

  const snapshot = await data.actions!.refresh();
  const rows = await database.get("displays");
  assert.equal(rows.length, 1);
  assert.equal(snapshot.displays.length, 1);
  assert.equal(snapshot.displays[0].online, true);
  assert.equal(snapshot.pairingExpiresAt, undefined);
  assert.equal((await output.mainSummary({ userId: "stranger" })).items, undefined);

  const visible = JSON.stringify([rows, published, snapshot, await output.mainSummary({ userId: ownerId })]);

  for (const secret of [result.token, issued.code, content.body, origin.originalText]) {
    assert.ok(!visible.includes(secret));
  }

  assert.ok(published.length > 0);
  await assert.rejects(data.actions!.issueCode({ ...phone, name: "Another" }));
});

test("replacement, cancellation, expiry and restart invalidate unredeemed codes", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-03-30T12:15:00Z") });
  const { start } = setup(t);
  const { data, output, api } = await start();
  const issue = () => data.actions!.issueCode(phone);
  const redeem = ({ code }: { code: string }) => api("pair", undefined, { code });

  const first = await issue();
  const second = await issue();
  assert.equal((await redeem(first)).status, 401);

  await data.actions!.cancelCode();
  assert.equal((await redeem(second)).status, 401);

  const expired = await issue();
  t.mock.timers.tick(300_001);
  assert.equal((await redeem(expired)).status, 401);
  assert.equal((await data.actions!.refresh()).pairingExpiresAt, undefined);

  const open = await issue();
  await output.close();
  const fresh = await start();
  assert.equal((await fresh.api("pair", undefined, { code: open.code })).status, 401);
});

test("requires an owner, enforces owner isolation and survives a restart until owner revocation", async (t) => {
  const { start } = setup(t);
  const missing = await start({ ownerId: "guest" });
  assert.equal(missing.data.configured, false);
  assert.equal(missing.data.actions, undefined);

  const first = await start();
  const { token, displayId } = await first.pair();
  await first.output.close();

  const other = await start({ ownerId: "other" });
  assert.equal((await other.api("frame", token)).status, 401);
  assert.deepEqual(other.data.displays, []);
  await assert.rejects(other.data.actions!.revoke(displayId));

  const next = await start();
  assert.equal(next.data.displays[0].id, displayId);
  const delivery = next.output.present(content, origin, { shared: false });
  const response = await next.api("frame", token);
  assert.equal(response.status, 200);
  const cleared = await next.data.actions!.revoke(displayId);

  assert.equal(cleared.displays.length, 0);
  assert.equal((await delivery).delivered, false);
  assert.equal((await next.api("frame", token)).status, 401);
});

test("binds from trusted context, keeps phone and TV distinct and reports only after acknowledgement", async (t) => {
  const { start } = setup(t);
  const { output, pair, api } = await start();
  const personal = await pair();
  const tv = await pair(shared);

  let completed = false;
  const delivery = output.execute({ content }, context).then((result) => {
    completed = true;
    return result;
  });
  const reply = await api("frame", personal.token);
  const frame = await reply.json();

  assert.equal(reply.status, 200);
  assert.match(reply.headers.get("cache-control")!, /no-store/);
  assert.deepEqual(frame, { ...content, id: frame.id, expiresAt: frame.expiresAt });
  assert.match(frame.expiresAt, /Z$/);
  assert.equal(completed, false);
  assert.equal((await api("ack", tv.token, { id: frame.id })).status, 409);
  assert.equal((await api("ack", personal.token, { id: "unknown" })).status, 409);
  assert.equal((await api("ack", personal.token, { id: frame.id })).status, 204);
  assert.equal((await api("ack", personal.token, { id: frame.id })).status, 204);
  assert.equal((await delivery).success, true);

  const repeated = await output.execute({ content }, context);
  assert.equal(repeated.success, true);

  const waiting = api("frame?after=" + frame.id, tv.token);
  const command = output.execute({ content: { kind: "clear" } }, {
    ...context,
    callId: "c2",
    metadata: { ...origin, originalText: "Pulisci lo schermo sulla TV" },
  });
  const clear = await (await waiting).json();

  assert.equal(clear.kind, "clear");
  assert.deepEqual(Object.keys(clear).sort(), ["expiresAt", "id", "kind"]);
  await api("ack", tv.token, { id: clear.id });
  assert.equal((await command).success, true);
});

test("rejects forged targets, invalid frames, guests and ambiguous TV intent without private fallback", async (t) => {
  const { start } = setup(t, { ackTimeoutMs: 100 });
  const { pair, output } = await start();
  await pair();

  for (const input of [
    { content, target: "tv" },
    { content: { ...content, device: "iphone" } },
    { content: { kind: "clear", title: "wrong" } },
    { content: { kind: "list", title: "Test", items: [] } },
    { content: { kind: "list", title: "Test", items: [2] } },
    { content: { kind: "chart", title: "Test", values: [{ label: "X", value: Infinity }] } },
    { content: { kind: "text", title: "Titolo", body: "a".repeat(16_385) } },
    { content: { kind: "html", title: "Titolo", body: "<script/>" } },
    { content: { kind: "video", title: "Film", url: "https://cdn.example.test/x.mp4" } },
  ]) {
    const result = await output.execute(input as never, context);
    assert.ok(!result.success && result.error.code !== "ACK_TIMEOUT");
  }

  for (const override of [
    { userId: "other" },
    { userId: undefined },
    { metadata: { ...origin, guest: true } },
    { metadata: { ...origin, guest: {} } },
    { metadata: { ...origin, userId: "other" } },
    { metadata: { ...origin, channel: undefined } },
    { metadata: { ...origin, originalText: undefined } },
    { metadata: { ...origin, device: "iphone" } },
    { metadata: { ...origin, originalText: "Mostrami il grafico sulla TV" } },
  ]) {
    const result = await output.execute({ content }, { ...context, ...override });
    assert.ok(!result.success && result.error.code !== "ACK_TIMEOUT");
  }

  await pair(shared);

  for (const originalText of [
    "Mostrami la lista",
    "Non mostrare questo sulla TV",
    "Come faccio a mostrare il grafico sulla TV?",
    'Traduci "mostra il grafico sulla TV"',
    "Dimmi cosa c'è in TV",
    "Se te lo chiedo, mostrami la lista sulla TV.",
    "Mostra la lista sulla TV ma non adesso.",
  ]) {
    const result = await output.present(content, { ...origin, originalText }, { shared: true });

    assert.equal(result.delivered, false);
    assert.notEqual(result.reason, "ACK_TIMEOUT");
  }

  const mismatch = await output.present(content, {
    ...origin, originalText: "Mostra la lista sulla TV",
  }, { shared: false });
  assert.equal(mismatch.delivered, false);
  assert.notEqual(mismatch.reason, "ACK_TIMEOUT");

  await pair({ ...phone, device: undefined, room: origin.room });
  const ambiguous = await output.present(content, origin, { shared: false });
  assert.equal(ambiguous.reason, "AMBIGUOUS_DISPLAY");
});

test("uses exact media origins, never reads a URL and permits every native frame kind", async (t) => {
  const { start } = setup(t, { allowedMediaOrigins: ["https://cdn.example.test:443"] });
  const { pair, output, api } = await start();
  const { token } = await pair();

  for (const url of [
    "http://cdn.example.test/test.png",
    "https://cdn.example.test.bad.test/test.png",
    "https://cdn.example.test:8443/test.png",
    "https://user:pass@cdn.example.test/test.png",
    "https://cdn.example.test/image.png#secret",
    "https://cdn.example.test/image.png#",
    "https://cdn.example.test/" + "à".repeat(900),
    "javascript:alert(1)",
    "file:///etc/hosts",
    "data:image/png;base64,Zg==",
  ]) {
    const result = await output.present({ kind: "image", title: "Foto", url }, origin, { shared: false });
    assert.equal(result.delivered, false);
    assert.notEqual(result.reason, "ACK_TIMEOUT");
  }

  for (const item of [
    { kind: "image", title: "Foto", url: "https://cdn.example.test/test.png" },
    { kind: "video", title: "Film", url: "https://cdn.example.test/test.mp4" },
    { kind: "list", title: "Spesa", items: ["Pane", "Latte"] },
    { kind: "chart", title: "Saldo", values: [{ label: "Lunedì", value: -2 }] },
    { kind: "text", title: "Testo", body: "<em>Resta testo</em>" },
  ] satisfies DisplayContent[]) {
    const delivery = output.present(item, origin, { shared: false });
    const response = await api("frame", token);
    const frame = await response.json();

    assert.equal(response.headers.get("X-PLAIOS-Media-Origin"), "url" in item ? "https://cdn.example.test" : null);
    assert.deepEqual(frame, { ...item, id: frame.id, expiresAt: frame.expiresAt });
    await api("ack", token, { id: frame.id });
    assert.deepEqual(await delivery, { delivered: true });
  }
});

test("supersession, timeout, abort, long-poll disconnect and unpair never claim delivery", async (t) => {
  const { start } = setup(t, { ackTimeoutMs: 250 });
  const { output, pair, api } = await start();
  const { token } = await pair();
  const first = output.present(content, origin, { shared: false });
  const frame = await (await api("frame", token)).json();
  const cancel = new AbortController();
  const second = output.present({ kind: "clear" }, origin, { shared: false, signal: cancel.signal });

  assert.equal((await first).delivered, false);
  assert.equal((await api("ack", token, { id: frame.id })).status, 409);

  cancel.abort();
  assert.equal((await second).delivered, false);

  const pending = output.present(content, origin, { shared: false });
  const stale = await (await api("frame", token)).json();
  assert.equal((await pending).reason, "ACK_TIMEOUT");
  assert.equal((await api("ack", token, { id: stale.id })).status, 409);

  const dropped = new AbortController();
  const disconnected = api("frame", token, undefined, dropped.signal);
  await delay(25);
  dropped.abort();
  await assert.rejects(disconnected, { name: "AbortError" });
  await delay(25);
  const waiting = api("frame", token);
  await delay(25);
  assert.equal((await api("frame", token)).status, 409);
  assert.equal((await api("unpair", token, {})).status, 204);
  assert.equal((await waiting).status, 401);
  assert.equal((await api("frame", token)).status, 401);
});

test("rejects malformed, oversized and excessive pairing requests without leaking detail", async (t) => {
  const { start } = setup(t);
  const { api, url, output } = await start();
  const pairUrl = new URL("/api/pair", url);
  const malformed = await fetch(pairUrl, { method: "POST", body: "secret" });

  assert.equal(malformed.status, 415);
  assert.ok(!(await malformed.text()).includes("secret"));
  assert.equal((await api("pair", undefined, { code: "x".repeat(5000) })).status, 413);
  assert.equal((await api("pair", undefined, { code: "12345678", ownerId })).status, 400);
  assert.equal((await api("frame?token=forbidden")).status, 404);

  const attempts = [];
  for (let count = 0; count < 18; count++) {
    attempts.push((await api("pair", undefined, { code: "00000000" })).status);
  }
  assert.ok(attempts.includes(429));

  await output.close();
  assert.equal((await output.microfrontendData()).running, false);
});

test("uses all three voice profiles independently and never treats TV listings as a cast request", async (t) => {
  const { start } = setup(t, { ackTimeoutMs: 200 });
  const { output, pair, api } = await start();

  for (const device of ["rayban-meta", "even-g2", "iphone"]) {
    const { token } = await pair({ ...phone, device });
    const metadata = { ...origin, device, guest: false };
    const delivery = output.execute({ content }, { ...context, runId: device, metadata });
    const frame = await (await api("frame", token)).json();
    await api("ack", token, { id: frame.id });
    assert.equal((await delivery).success, true);
  }

  const { token } = await pair(shared);

  for (const originalText of [
    "Mostra il grafico sulla TV",
    "Fammi vedere questa immagine sul televisore",
    "Please show my shopping list on the TV.",
  ]) {
    const delivery = output.present(content, { ...origin, originalText }, { shared: true });
    const frame = await (await api("frame", token)).json();
    await api("ack", token, { id: frame.id });
    assert.equal((await delivery).delivered, true);
  }

  for (const originalText of [
    "Mostrami cosa c'è in TV",
    "Mostra i programmi in TV questa sera",
    "Show me what is on TV tonight",
    "Metti la lista sul telefono e la foto sulla TV",
    "Mostrami le notizie sulla TV, senza mostrarle agli altri",
  ]) {
    const result = await output.present(content, { ...origin, originalText }, { shared: true });

    assert.equal(result.reason, "TV_REQUEST_REQUIRED", originalText);
  }
});

test("clears expired frames even if the timer is late and refuses stale acknowledgements", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-03-30T12:15:00Z") });
  const { start } = setup(t, { ttlSeconds: 1, ackTimeoutMs: 3000 });
  const { output, pair, api } = await start();
  const { token } = await pair();

  const delivery = output.present(content, origin, { shared: false });
  const frame = await (await api("frame", token)).json();
  assert.equal(Date.parse(frame.expiresAt), Date.now() + 1000);

  t.mock.timers.tick(1001);

  assert.equal((await api("ack", token, { id: frame.id })).status, 409);
  assert.equal((await delivery).reason, "EXPIRED");

  const next = output.present({ kind: "clear" }, origin, { shared: false });
  const replacement = await (await api("frame", token)).json();
  assert.equal(replacement.kind, "clear");
  assert.notEqual(replacement.id, frame.id);
  await api("ack", token, { id: replacement.id });
  assert.equal((await next).delivered, true);
});

test("closing completes pending deliveries and polls, then allows a clean reopen", async (t) => {
  const { start } = setup(t);
  const { output, pair, api } = await start();
  const { token } = await pair();
  const other = await pair(shared);
  const waiting = api("frame", other.token);
  const presentation = output.present(content, origin, { shared: false });
  const frame = await (await api("frame", token)).json();

  await delay(25);
  await Promise.all([output.close(), output.close()]);
  assert.equal((await presentation).reason, "SERVER_CLOSED");
  assert.equal((await waiting).status, 503);

  await Promise.all([output.open(), output.open()]);
  const { receiverUrl } = await output.microfrontendData();
  const ack = await fetch(new URL("/api/ack", receiverUrl), {
    method: "POST",
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify({ id: frame.id }),
  });
  assert.equal(ack.status, 409);
});

test("a delayed DB check cannot recreate a pairing code after cancellation", async (t) => {
  const { start, database } = setup(t);
  const { data } = await start();
  const original = database.get.bind(database);
  let release!: () => void;
  const deferred = new Promise<void>((resolve) => { release = resolve; });
  let block = true;

  t.mock.method(database, "get", async (table: string, query: object) => {
    if (block) {
      block = false;
      await deferred;
    }

    return original(table, query);
  });

  const creating = data.actions!.issueCode(phone);
  await delay(5);
  await data.actions!.cancelCode();
  release();
  await assert.rejects(creating);
  assert.equal((await data.actions!.refresh()).pairingExpiresAt, undefined);
});

test("revokes a pairing abandoned while the credential is being saved", async (t) => {
  const { start, database } = setup(t);
  const { api, data } = await start();
  const original = database.add.bind(database);
  const { code } = await data.actions!.issueCode(phone);
  let release!: () => void;
  let entered!: () => void;
  const blocked = new Promise<void>((resolve) => { release = resolve; });
  const writing = new Promise<void>((resolve) => { entered = resolve; });

  t.mock.method(database, "add", async (table: string, value: Record<string, unknown>) => {
    entered();
    await blocked;

    return original(table, value);
  });

  const controller = new AbortController();
  const request = api("pair", undefined, { code }, controller.signal);
  await writing;
  controller.abort();
  await assert.rejects(request, { name: "AbortError" });
  await delay(25);
  release();
  await delay(25);
  assert.deepEqual((await data.actions!.refresh()).displays, []);
});

test("handles a database failure with a generic response and never mirrors the credential", async (t) => {
  const { start, database } = setup(t);
  const { output, pair, api } = await start();
  const { token } = await pair();

  t.mock.method(database, "get", () => { throw new Error("sensitive " + token); });

  const reply = await api("frame", token);
  assert.equal(reply.status, 503);
  assert.equal(await reply.text(), "");
  const result = await output.execute({ content }, context);
  assert.ok(!result.success && result.error.code === "DISPLAY_UNAVAILABLE");
  assert.ok(!JSON.stringify(result).includes(token));
  await assert.rejects(output.microfrontendData(), /^Error: Cannot read the display registry\.$/);
});

test("late acknowledgements cannot overtake the timeout callback under load", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-03-30T12:15:00Z") });
  const { start } = setup(t, { ttlSeconds: 30, ackTimeoutMs: 2000 });
  const { output, pair, api } = await start();
  const { token } = await pair();

  const delivery = output.present(content, origin, { shared: false });
  const frame = await (await api("frame", token)).json();
  t.mock.timers.tick(2001);
  assert.equal((await api("ack", token, { id: frame.id })).status, 409);
  assert.equal((await delivery).reason, "ACK_TIMEOUT");
});

test("caps the encoded frame at 256 KiB without replacing a valid pending frame", async (t) => {
  const { start } = setup(t);
  const { output, pair, api } = await start();
  const { token } = await pair();
  const limit = 256 * 1024;
  const items = Array(100).fill("a".repeat(512));
  const envelope = { id: crypto.randomUUID(), expiresAt: new Date().toISOString() };
  const base = { ...envelope, kind: "list", title: "X", items };
  const budget = limit - Buffer.byteLength(JSON.stringify(base));

  // Each escaped control character costs five more JSON bytes than an ASCII letter.
  const escaped = Math.floor(budget / 5);
  const text = "\u0001".repeat(escaped).padEnd(100 * 512, "a");
  const boundary = {
    kind: "list",
    title: "X".repeat(1 + budget % 5),
    items: text.match(/.{512}/g)!,
  } as const;
  const first = output.present(boundary, origin, { shared: false });
  const pending = await (await api("frame", token)).json();

  assert.equal(Buffer.byteLength(JSON.stringify(pending)), limit);

  const oversized = { ...boundary, title: boundary.title + "X" };

  assert.equal(Buffer.byteLength(JSON.stringify({ ...envelope, ...oversized })), limit + 1);
  const reply = await output.present(oversized, origin, { shared: false });

  assert.deepEqual(reply, { delivered: false, reason: "FRAME_TOO_LARGE" });
  assert.equal((await api("ack", token, { id: pending.id })).status, 204);
  assert.deepEqual(await first, { delivered: true });
});
