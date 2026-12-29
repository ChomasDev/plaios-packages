import assert from "node:assert/strict";
import { link, mkdir, mkdtemp, readdir, rm, symlink, truncate, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

import { TelegramMediaCapability } from "@plaios/action-telegram-media";

const chatId = "124578976";
const botToken = "987654:fake-test-token";
const message = { filename: "spesa.txt", text: "Caffè\nLatte" };

function turn(originalText = "Mandami un file", id = 1) {
  return {
    runId: "run-" + id, callId: "call-" + id, startedAt: new Date(),
    userId: "mapped-owner", sessionId: "telegram-" + chatId + "-abc",
    metadata: { channel: "telegram", originalText, inputMessageId: "telegram-" + id },
  };
}

function fixture(options = {}) {
  const calls = [];
  const action = new TelegramMediaCapability({
    chatId, botToken, cwd: import.meta.dirname,
    fetch: async (url, init) => {
      calls.push({ url, ...init });
      return Response.json({ ok: true, result: { message_id: 45, chat: { id: chatId } } });
    },
    ...options,
  });
  return { action, calls };
}

async function workspace(t) {
  const cwd = await mkdtemp(join(import.meta.dirname, ".media-"));
  t.after(() => rm(cwd, { force: true, recursive: true }));
  const outbox = join(cwd, ".agent-os", "data", "telegram", "outbox");
  return { cwd, outbox, ...fixture({ cwd }) };
}

function safe(value, ...extras) {
  const json = JSON.stringify(value);
  for (const secret of [chatId, botToken, import.meta.dirname, ...extras]) {
    assert.equal(json.includes(secret), false);
  }
}

test("creates a UTF-8 attachment in memory with no outbox, polling or text echo", async (t) => {
  const { action, calls, cwd } = await workspace(t);
  const result = await action.execute(message, turn("Mi mandi la lista della spesa in un file di testo?"));
  assert.equal(result.success, true);
  assert.equal(result.data.kind, "document");
  assert.deepEqual(await readdir(cwd), []);
  assert.equal(calls.length, 1);
  const call = calls[0];
  assert.equal(call.url, "https://api.telegram.org/bot" + botToken + "/sendDocument");
  assert.equal(call.method, "POST");
  assert.equal(call.redirect, "error");
  assert.deepEqual([...call.body.keys()], ["chat_id", "disable_notification", "document"]);
  assert.equal(call.body.get("chat_id"), chatId);
  assert.equal(call.body.get("disable_notification"), "true");
  const file = call.body.get("document");
  assert.equal(file.name, message.filename);
  assert.equal(file.type, "text/plain");
  assert.equal(await file.text(), message.text);
  const request = new Request(call.url, call);
  assert.match(request.headers.get("content-type"), /^multipart\/form-data; boundary=/);
  safe([result, action, action.manifest, action.docs(), action.microfrontendData()], "Caffè");
  assert.deepEqual(action.manifest.inputSchema.required, ["filename", "text"]);
  assert.equal(action.manifest.inputSchema.additionalProperties, false);
  assert.deepEqual(action.manifest.inputSchema.properties.text.type, ["string", "null"]);
});

test("supports CSV and Markdown, including voice transcripts and quotes with a new explicit request", async () => {
  const { action, calls } = fixture();
  const csv = { filename: "dati.csv", text: "città,abitanti\nRoma,100" };
  const md = { filename: "piano.md", text: "# Piano\n1. Spesa" };
  assert.equal((await action.execute(csv, turn("[Voice message, transcribed]\nPuoi mandarmi il CSV?"))).success, true);
  assert.equal((await action.execute(md, turn("[In reply to your earlier message]\nNon inviare niente\n[End of replied-to message]\n\nInviami il piano in Markdown"))).success, true);
  assert.deepEqual(calls.map(({ body }) => body.get("document").type), ["text/csv", "text/markdown"]);
});

test("uploads the prepared bytes using the matching Bot API method and multipart field", async (t) => {
  const { outbox, action, calls } = await workspace(t);
  await mkdir(outbox, { recursive: true });
  for (const [filename, body, request, method, field, mime] of [
    ["paesaggio.png", Buffer.from("89504e470d0a1a0a", "hex"), "Mandami l'immagine", "sendPhoto", "photo", "image/png"],
    ["Caffè 01.JPG", Buffer.from("ffd8ffe0", "hex"), "Mi invii la foto in JPEG?", "sendPhoto", "photo", "image/jpeg"],
    ["video.mp4", Buffer.from("\x00\x00\x00\x18ftypisom"), "Crea un video e mandamelo", "sendVideo", "video", "video/mp4"],
    ["report.pdf", Buffer.from("%PDF-1.6"), "Puoi inviarmi il PDF?", "sendDocument", "document", "application/pdf"],
    ["dati.csv", Buffer.from("a,b\n1,2"), "Mandami il file qui", "sendDocument", "document", "text/csv"],
  ]) {
    await writeFile(join(outbox, filename), body);
    const result = await action.execute({ filename, text: null }, turn(request));
    assert.equal(result.success, true, filename);
    const call = calls.at(-1);
    assert.equal(call.url, "https://api.telegram.org/bot" + botToken + "/" + method);
    const uploaded = call.body.get(field);
    assert.equal(uploaded.name, filename);
    assert.equal(uploaded.type, mime);
    assert.deepEqual(Buffer.from(await uploaded.arrayBuffer()), body);
    safe(result, filename);
  }
  assert.equal(calls.length, 5);
});

test("rejects cross-channel, wrong-chat, anonymous and guest turns and invalid destinations", async () => {
  const { action, calls } = fixture();
  for (const id of ["-100123", "0", "@channel", " ", "12/../34"]) assert.throws(() => fixture({ chatId: id }));
  assert.throws(() => fixture({ botToken: "test/token" }));
  for (const session of [
    { sessionId: "telegram-" + chatId + "0-abc" }, { sessionId: "telegram-" + chatId + "-" },
    { sessionId: "web-abc" }, { userId: undefined }, { userId: "  " },
    ...[{ guest: true }, { guest: "true" }, { chatId: "99" }, { telegramUserId: "99" }, { channel: "web" }, { channel: "cron" },
      { channel: "subagent" }, { channel: undefined }].map((fields) => ({ metadata: { ...turn().metadata, ...fields } })),
  ]) {
    const result = await action.execute(message, { ...turn(), ...session });
    assert.equal(result.error.code, "WRONG_CHAT");
  }
  for (const extra of [{ chat_id: 100 }, { chatId: "other" }, { url: "https://example.test/a" }, { path: "other" }]) {
    assert.equal((await action.execute({ ...message, ...extra }, turn())).error.code, "INVALID_INPUT");
  }
  assert.equal(calls.length, 0);
});

test("requires explicit current-turn attachment intent and respects requested format", async () => {
  const { action, calls } = fixture();
  for (const request of [
    "", null, "Scrivimi la lista", "Mandami la spesa", "Come si invia un file?", "Non mandarmi il file.",
    "Inviami la foto", "Mandami il PDF", "Mandami il file via email", 'Ripeti "mandami il file".',
    "Mandami il file video", "Traduci 'mandami il file' in francese",
    "[In reply to your earlier message]\nInviami il file\n[End of replied-to message]\n\nVa bene",
  ]) {
    const result = await action.execute(message, turn(request));
    assert.equal(result.error.code, "REQUEST_REQUIRED", request);
  }
  assert.equal(calls.length, 0);
});

test("refuses traversal, hidden files, credentials, unsupported formats and unsafe outboxes", async () => {
  const { action, calls } = fixture();
  for (const directory of [".", "", ".agent-os", "out/../sub", "../out", "/tmp/export", "secret\\file", "a//b"]) {
    assert.throws(() => fixture({ outboxDirectory: directory }));
  }
  for (const filename of [
    ".env", ".env.txt", "secrets.txt", "file.env.txt", "sub/file.txt", "../file.txt", "/etc/passwd",
    "https://example.test/a.pdf", "C:\\export.txt", "file\u0000.txt", ".hidden.txt", "file.php", "file.zip",
    "tool.exe.pdf", "payload.js", "report.json", "config.yaml", "a".repeat(91) + ".txt",
  ]) {
    const result = await action.execute({ filename, text: null }, turn());
    assert.match(result.error.code, /^(INVALID_INPUT|UNSUPPORTED_FORMAT)$/, filename);
  }
  for (const text of ["", "  ", 13, {}, "\x00", botToken, "API_KEY=token-value", "-----BEGIN PRIVATE KEY-----"]) {
    const result = await action.execute({ ...message, text }, turn());
    assert.equal(result.success, false);
    safe(result, "token-value");
  }
  const binary = await action.execute({ filename: "report.pdf", text: "%PDF-1.0" }, turn());
  assert.equal(binary.error.code, "INVALID_TEXT");
  assert.equal(calls.length, 0);
});

test("refuses symlinks, hardlinks, folders, missing and incorrectly labelled exports", async (t) => {
  const { action, calls, cwd, outbox } = await workspace(t);
  await mkdir(outbox, { recursive: true });
  const privateFile = join(cwd, "outside.txt");
  await writeFile(privateFile, "do not upload");
  await symlink(privateFile, join(outbox, "link.txt"));
  await link(privateFile, join(outbox, "hard.txt"));
  await mkdir(join(outbox, "folder.txt"));
  await writeFile(join(outbox, "fake.png"), "wrong file");
  await writeFile(join(outbox, "binary.txt"), Buffer.from([255, 254, 253]));
  await symlink(join(cwd, ".agent-os", "data", "telegram"), join(cwd, "shortcut"));
  const alias = fixture({ cwd, outboxDirectory: "shortcut/outbox" });
  await writeFile(join(outbox, "ok.txt"), "valid");
  assert.equal((await alias.action.execute({ filename: "ok.txt", text: null }, turn())).success, false);
  assert.equal(alias.calls.length, 0);
  for (const filename of ["link.txt", "hard.txt", "folder.txt", "missing.txt", "fake.png", "binary.txt"]) {
    const result = await action.execute({ filename, text: null }, turn());
    assert.equal(result.success, false, filename);
    safe(result, "do not upload", filename);
  }
  assert.equal(calls.length, 0);
});

test("enforces byte caps and allows safe correction before sending", async (t) => {
  const { outbox, action, calls } = await workspace(t);
  await mkdir(outbox, { recursive: true });
  for (const [filename, tooBig] of [["photo.jpg", 10_000_001], ["video.mp4", 50_000_001], ["report.pdf", 50_000_001]]) {
    await writeFile(join(outbox, filename), "");
    await truncate(join(outbox, filename), tooBig);
    const result = await action.execute({ filename, text: null }, turn());
    assert.equal(result.error.code, "FILE_TOO_LARGE");
  }
  const text = "à".repeat(32_768);
  assert.equal((await action.execute({ ...message, text: text + "a" }, turn())).error.code, "TEXT_TOO_LARGE");
  assert.equal(calls.length, 0);
  assert.equal((await action.execute({ ...message, text }, turn())).success, true);
  assert.equal(calls.length, 1);
});

test("deduplicates parallel and repeated requests for a filename while allowing a fresh turn", async () => {
  const { action, calls } = fixture();
  const results = await Promise.all([action.execute(message, turn()), action.execute(message, turn())]);
  assert.deepEqual(results.map((result) => result.data.alreadySent), [false, true]);
  const repeat = await action.execute({ ...message, filename: "SPESA.TXT" }, { ...turn(), runId: "new-run" });
  assert.equal(repeat.data.alreadySent, true);
  assert.equal(calls.length, 1);
  assert.equal((await action.execute(message, turn("Inviami il file", 2))).data.alreadySent, false);
  assert.equal(calls.length, 2);
});

test("never echoes the request URL, response body or transport error and never automatically retries", async () => {
  for (const send of [
    () => { throw new Error("transport-error " + botToken); },
    () => new Response(botToken, { status: 429 }),
    () => Response.json({ ok: false, description: botToken }),
    () => new Response(botToken),
    () => Response.json({ ok: true, result: {} }),
  ]) {
    let count = 0;
    const { action } = fixture({ fetch: async () => { count += 1; return send(); } });
    const first = await action.execute(message, turn());
    assert.equal(first.success, false);
    assert.equal(first.error.retryable, false);
    safe(first, "transport-error");
    assert.deepEqual(await action.execute(message, turn()), first);
    assert.equal(count, 1);
  }
});

test("honors preflight cancellation, in-flight cancellation and the configured upload timeout", async () => {
  const before = new AbortController();
  before.abort(new Error(botToken));
  const { action, calls } = fixture();
  assert.equal((await action.execute(message, { ...turn(), signal: before.signal })).error.code, "ABORTED");
  assert.equal(calls.length, 0);
  for (const cancel of [true, false]) {
    const controller = new AbortController();
    const stalled = fixture({
      timeoutMs: cancel ? 500 : "15",
      fetch: async (_, { signal }) => new Promise((resolve, reject) => {
        const guard = setTimeout(() => resolve(Response.json({ ok: true, result: { message_id: 1 } })), 1000);
        signal.addEventListener("abort", () => { clearTimeout(guard); reject(signal.reason); }, { once: true });
        if (cancel) controller.abort(new Error(botToken));
      }),
    });
    const result = await stalled.action.execute(message, { ...turn(), signal: controller.signal });
    assert.equal(result.error.code, "UNCONFIRMED");
    safe(result);
  }
});
