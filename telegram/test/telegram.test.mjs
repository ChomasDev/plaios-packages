import assert from "node:assert/strict";
import { access, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { TelegramAdapter, TelegramOutput } from "../dist/src/index.js";

test("sends streamed output and splits long Telegram messages", async () => {
  const requests = [];
  const output = new TelegramOutput({
    botToken: "bot-token",
    bubbleDelayMs: 0,
    inputDebounceMs: 0,
    chatId: "chat-123",
    fetch: async (input, init) => {
      requests.push({
        url: String(input),
        body: JSON.parse(String(init?.body)),
      });
      return jsonResponse({ ok: true });
    },
  });

  async function* content() {
    yield "x".repeat(4_096);
    yield "y";
  }

  await output.write(content());

  assert.equal(requests.length, 2);
  assert.equal(
    requests[0]?.url,
    "https://api.telegram.org/botbot-token/sendMessage",
  );
  assert.deepEqual(
    requests.map(({ body }) => body),
    [
      { chat_id: "chat-123", text: "x".repeat(4_096) },
      { chat_id: "chat-123", text: "y", disable_notification: true },
    ],
  );
});

test("keeps a session, maps users, and rotates the session on /new", async () => {
  const sent = [];
  const received = [];
  let updatesReturned = false;

  const adapter = new TelegramAdapter({
    botToken: "bot-token",
    bubbleDelayMs: 0,
    inputDebounceMs: 0,
    chatId: "123",
    pollTimeoutSeconds: 0,
    userIdMap: "456:thomas",
    fetch: async (input, init) => {
      const method = String(input).split("/").at(-1);
      const body = JSON.parse(String(init?.body));

      if (method === "sendMessage" || method === "sendChatAction") {
        sent.push(body);
        return jsonResponse({ ok: true });
      }
      if (updatesReturned) {
        return jsonResponse({ ok: true, result: [] });
      }

      updatesReturned = true;
      return jsonResponse({
        ok: true,
        result: [
          update(1, 10, "hello"),
          update(2, 11, "/new"),
          update(3, 12, "hello again"),
        ],
      });
    },
  });

  await adapter.start(async (message) => {
    received.push({
      text: message.text,
      sessionId: message.sessionId,
      userId: message.userId,
      telegramUserId: message.metadata?.telegramUserId,
    });
    await adapter.write(`reply: ${message.text}`);
    if (received.length === 2) {
      await adapter.stop();
    }
  });

  assert.equal(received.length, 2);
  assert.notEqual(received[0]?.sessionId, received[1]?.sessionId);
  assert.deepEqual(
    received.map(({ userId, telegramUserId }) => ({
      userId,
      telegramUserId,
    })),
    [
      { userId: "thomas", telegramUserId: "456" },
      { userId: "thomas", telegramUserId: "456" },
    ],
  );
  assert.deepEqual(sent, [
    { chat_id: "123", action: "typing" },
    { chat_id: "123", text: "reply: hello" },
    { chat_id: "123", text: "Started a new conversation." },
    { chat_id: "123", action: "typing" },
    { chat_id: "123", text: "reply: hello again" },
  ]);
});

test("refreshes typing during a long request and stops after it finishes", async () => {
  const actions = [];
  let updatesReturned = false;
  let finishWork;
  let startedWork;
  const workStarted = new Promise((resolve) => { startedWork = resolve; });
  const workFinished = new Promise((resolve) => { finishWork = resolve; });

  const adapter = new TelegramAdapter({
    botToken: "bot-token",
    bubbleDelayMs: 0,
    inputDebounceMs: 0,
    chatId: "123",
    pollTimeoutSeconds: 0,
    fetch: async (input, init) => {
      const method = String(input).split("/").at(-1);
      if (method === "sendChatAction") {
        actions.push(JSON.parse(String(init?.body)));
        return jsonResponse({ ok: true, result: true });
      }
      if (updatesReturned) return jsonResponse({ ok: true, result: [] });
      updatesReturned = true;
      return jsonResponse({ ok: true, result: [update(1, 10, "long task")] });
    },
  });

  const listening = adapter.start(async () => {
    startedWork();
    await workFinished;
    await adapter.stop();
  });
  await workStarted;
  assert.deepEqual(actions, [{ chat_id: "123", action: "typing" }]);
  await new Promise((resolve) => setTimeout(resolve, 4_100));
  assert.equal(actions.length, 2);
  finishWork();
  await listening;
  assert.equal(actions.length, 2);
});

test("keeps processing when Telegram rejects a typing action", async () => {
  let updatesReturned = false;
  const sent = [];
  const errors = [];
  let finishWork;
  let reportError;
  const workFinished = new Promise((resolve) => { finishWork = resolve; });
  const errorReported = new Promise((resolve) => { reportError = resolve; });
  const adapter = new TelegramAdapter({
    botToken: "bot-token",
    bubbleDelayMs: 0,
    inputDebounceMs: 0,
    chatId: "123",
    pollTimeoutSeconds: 0,
    onError: (error) => { errors.push(error); reportError(); },
    fetch: async (input, init) => {
      const method = String(input).split("/").at(-1);
      if (method === "sendChatAction") {
        return new Response(JSON.stringify({ ok: false, description: "unavailable" }), { status: 503 });
      }
      if (method === "sendMessage") {
        sent.push(JSON.parse(String(init?.body)));
        return jsonResponse({ ok: true });
      }
      if (updatesReturned) return jsonResponse({ ok: true, result: [] });
      updatesReturned = true;
      return jsonResponse({ ok: true, result: [update(1, 10, "hello")] });
    },
  });

  const listening = adapter.start(async () => {
    await workFinished;
    await adapter.write("reply");
    await adapter.stop();
  });
  await errorReported;
  finishWork();
  await listening;

  assert.deepEqual(sent, [{ chat_id: "123", text: "reply" }]);
  assert.equal(errors.length, 1);
});

test("does not wait for a stalled typing request", async () => {
  let updatesReturned = false;
  let aborted = false;
  let processed = false;
  const adapter = new TelegramAdapter({
    botToken: "bot-token",
    bubbleDelayMs: 0,
    inputDebounceMs: 0,
    chatId: "123",
    pollTimeoutSeconds: 0,
    fetch: async (input, init) => {
      const method = String(input).split("/").at(-1);
      if (method === "sendChatAction") {
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            aborted = true;
            reject(new Error("aborted"));
          }, { once: true });
        });
      }
      if (updatesReturned) return jsonResponse({ ok: true, result: [] });
      updatesReturned = true;
      return jsonResponse({ ok: true, result: [update(1, 10, "hello")] });
    },
  });

  await adapter.start(async () => {
    processed = true;
    await adapter.stop();
  });

  assert.equal(processed, true);
  assert.equal(aborted, true);
});

test("keeps downloaded photos on disk and tells the agent where they are", async () => {
  const received = [];
  let updatesReturned = false;
  const photoDirectory = await mkdtemp(join(tmpdir(), "telegram-photos-"));

  const adapter = new TelegramAdapter({
    botToken: "bot-token",
    bubbleDelayMs: 0,
    inputDebounceMs: 0,
    chatId: "123",
    pollTimeoutSeconds: 0,
    photoDirectory,
    fetch: async (input, init) => {
      const url = String(input);
      if (url.includes("/file/botbot-token/")) {
        return new Response(Uint8Array.from([0xff, 0xd8, 0xff]), {
          status: 200,
          headers: {
            "content-type": "image/jpeg",
            "content-length": "3",
          },
        });
      }

      const method = url.split("/").at(-1);
      if (method === "getFile") {
        return jsonResponse({
          ok: true,
          result: { file_path: "photos/image.jpg", file_size: 3 },
        });
      }
      if (updatesReturned) {
        return jsonResponse({ ok: true, result: [] });
      }

      void init;
      updatesReturned = true;
      return jsonResponse({
        ok: true,
        result: [photoUpdate(4, 13)],
      });
    },
  });

  await adapter.start(async (message) => {
    const attachment = message.attachments?.[0];
    assert.equal(attachment?.type, "image");
    assert.ok(attachment?.path);
    await access(attachment.path);
    received.push({
      text: message.text,
      path: attachment.path,
      mediaType: attachment.mediaType,
      hasPhoto: message.metadata?.hasPhoto,
    });
    await adapter.stop();
  });

  const path = join(photoDirectory, "2023-11-14-13.jpg");
  assert.deepEqual(received, [
    {
      text: `Describe this image.\n\n[Photo saved on the server, still usable by tools and in later messages:\n${path}\n]`,
      path,
      mediaType: "image/jpeg",
      hasPhoto: true,
    },
  ]);
  await access(path);
  await rm(photoDirectory, { recursive: true, force: true });
});

test("handles an album as one turn with all its photos and its caption", async () => {
  const photoDirectory = await mkdtemp(join(tmpdir(), "telegram-photos-"));
  const received = [];
  const adapter = scriptedAdapter(
    [
      albumUpdate(1, 21, "album-1"),
      albumUpdate(2, 22, "album-1", "fai il render"),
      albumUpdate(3, 23, "album-1"),
      update(4, 24, "dopo"),
    ],
    { photoDirectory },
  );

  await adapter.start(async (message) => {
    received.push(message);
  });

  assert.equal(received.length, 2);
  const [album, next] = received;
  assert.equal(album.attachments.length, 3);
  assert.deepEqual(
    album.attachments.map(({ path }) => path),
    [21, 22, 23].map((id) => join(photoDirectory, `2023-11-14-${id}.jpg`)),
  );
  assert.ok(album.text.startsWith("fai il render\n\n[3 photos saved on the server"));
  assert.equal(album.metadata.mediaGroupId, "album-1");
  assert.equal(album.metadata.messageId, 22);
  assert.equal(next.text, "dopo");
  await rm(photoDirectory, { recursive: true, force: true });
});

test("a reply to an earlier photo carries where it was saved", async () => {
  const photoDirectory = await mkdtemp(join(tmpdir(), "telegram-photos-"));
  const received = [];
  const photo = photoUpdate(1, 31, "salotto");
  const adapter = scriptedAdapter(
    [photo, replyUpdate(2, 32, "usa questa", photo.message)],
    { photoDirectory },
  );

  await adapter.start(async (message) => {
    received.push(message.text);
  });

  assert.equal(
    received[1],
    `[In reply to an earlier message from the user (photo), sent 2023-11-14 22:13 UTC]\nSaved at ${join(photoDirectory, "2023-11-14-31.jpg")}\nCaption: salotto\n[End of replied-to message]\n\nusa questa`,
  );
  await rm(photoDirectory, { recursive: true, force: true });
});

test("tells the user when answering fails instead of staying silent", async () => {
  const sent = [];
  const errors = [];
  let updatesReturned = false;
  const adapter = new TelegramAdapter({
    botToken: "bot-token",
    bubbleDelayMs: 0,
    inputDebounceMs: 0,
    chatId: "123",
    pollTimeoutSeconds: 0,
    onError: (error) => { errors.push(error); },
    fetch: async (input, init) => {
      const method = String(input).split("/").at(-1);
      const body = JSON.parse(String(init?.body));
      if (method === "sendMessage") sent.push(body.text);
      if (method !== "getUpdates") return jsonResponse({ ok: true });
      if (updatesReturned) {
        await adapter.stop();
        return jsonResponse({ ok: true, result: [] });
      }
      updatesReturned = true;
      return jsonResponse({ ok: true, result: [update(1, 10, "hello")] });
    },
  });

  await adapter.start(async () => {
    throw new Error("refresh token was revoked");
  });

  assert.deepEqual(sent, ["I could not finish that request. Please try again in a moment."]);
  assert.equal(errors[0]?.message, "refresh token was revoked");
});

test("includes the replied-to message and prefers a partial quote", async () => {
  const received = [];
  const adapter = scriptedAdapter([
    replyUpdate(1, 20, "and what about this?", {
      message_id: 19,
      date: 1_700_000_000,
      text: "Buy milk and bread tomorrow",
      chat: { id: 123 },
      from: { id: 456, first_name: "Thomas" },
    }),
    replyUpdate(2, 21, "why?", {
      message_id: 19,
      date: 1_700_000_000,
      text: "Buy milk and bread tomorrow",
      chat: { id: 123 },
      from: { id: 456 },
    }),
  ], { quoteOn: 2, quote: "bread" });

  await adapter.start(async (message) => {
    received.push(message);
    if (received.length === 2) await adapter.stop();
  });

  assert.equal(
    received[0]?.text,
    [
      "[In reply to an earlier message from the user, sent 2023-11-14 22:13 UTC]",
      "Buy milk and bread tomorrow",
      "[End of replied-to message]",
      "",
      "and what about this?",
    ].join("\n"),
  );
  assert.equal(received[0]?.metadata?.replyToMessageId, 19);
  assert.equal(received[0]?.metadata?.replyToRole, "user");
  assert.match(received[1]?.text ?? "", /\nQuoted part: bread\n/);
  assert.doesNotMatch(received[1]?.text ?? "", /milk/);
  assert.equal(received[1]?.metadata?.replyQuote, true);
});

test("truncates long replied-to text", async () => {
  const received = [];
  const adapter = scriptedAdapter([
    replyUpdate(1, 20, "summarize", {
      message_id: 19,
      date: 1_700_000_000,
      text: "z".repeat(3_000),
      chat: { id: 123 },
      from: { id: 456 },
    }),
  ]);

  await adapter.start(async (message) => {
    received.push(message.text);
    await adapter.stop();
  });

  assert.match(received[0] ?? "", new RegExp(`\\n${"z".repeat(1_500)}…\\n`));
});

test("recognizes a reply to the assistant through the messages it sent", async () => {
  const received = [];
  const adapter = scriptedAdapter([
    update(1, 10, "what is on my agenda?"),
    replyUpdate(2, 12, "move it to friday", {
      message_id: 500,
      date: 1_700_000_100,
      text: "Dentist at 15:00",
      chat: { id: 123 },
    }),
  ]);

  await adapter.start(async (message) => {
    received.push(message);
    if (received.length === 1) {
      await adapter.write("Dentist at 15:00");
      return;
    }
    await adapter.stop();
  });

  assert.equal(
    received[1]?.text,
    [
      "[In reply to your earlier message, sent 2023-11-14 22:15 UTC]",
      "Dentist at 15:00",
      "[End of replied-to message]",
      "",
      "move it to friday",
    ].join("\n"),
  );
  assert.equal(received[1]?.metadata?.replyToRole, "assistant");
  assert.equal(received[1]?.metadata?.replyToSessionId, received[0]?.sessionId);
});

test("transcribes a voice message and reuses the transcript when it is replied to", async () => {
  const received = [];
  const transcriptions = [];
  const adapter = scriptedAdapter(
    [
      voiceUpdate(1, 30, { caption: "for tomorrow" }),
      replyUpdate(2, 31, "add it to the list", {
        message_id: 30,
        date: 1_700_000_000,
        voice: { file_id: "voice-30", duration: 4 },
        chat: { id: 123 },
        from: { id: 456 },
      }),
    ],
    {
      openaiApiKey: "sk-test",
      transcribe: async (input, init) => {
        transcriptions.push({
          url: String(input),
          authorization: new Headers(init?.headers).get("authorization"),
          model: init?.body?.get("model"),
          language: init?.body?.get("language"),
          fileName: init?.body?.get("file")?.name,
          fileType: init?.body?.get("file")?.type,
        });
        return jsonResponse({ text: " ciao, ricordami il latte " });
      },
    },
  );

  await adapter.start(async (message) => {
    received.push(message);
    if (received.length === 2) await adapter.stop();
  });

  assert.deepEqual(transcriptions, [
    {
      url: "https://api.openai.com/v1/audio/transcriptions",
      authorization: "Bearer sk-test",
      model: "gpt-4o-mini-transcribe",
      language: "it",
      fileName: "voice.ogg",
      fileType: "audio/ogg",
    },
  ]);
  assert.equal(
    received[0]?.text,
    "[Voice message, transcribed]\nciao, ricordami il latte\nCaption: for tomorrow",
  );
  assert.equal(received[0]?.metadata?.telegramAudioKind, "voice");
  assert.equal(received[0]?.metadata?.transcribed, true);
  assert.equal(
    received[1]?.text,
    [
      "[In reply to an earlier message from the user (voice message), sent 2023-11-14 22:13 UTC]",
      "Transcript: ciao, ricordami il latte",
      "[End of replied-to message]",
      "",
      "add it to the list",
    ].join("\n"),
  );
});

test("tells the user when transcription fails and does not call the agent", async () => {
  const errors = [];
  let called = false;
  const adapter = scriptedAdapter([voiceUpdate(1, 30)], {
    openaiApiKey: "sk-test",
    onError: (error) => { errors.push(error); },
    transcribe: async () =>
      new Response(JSON.stringify({ error: { message: "Audio file might be corrupted" } }), { status: 400 }),
  });

  await adapter.start(async () => { called = true; });

  assert.equal(called, false);
  assert.deepEqual(adapter.sentTexts, [
    "I could not transcribe that voice message. Please try again or send it as text.",
  ]);
  assert.match(errors[0]?.message ?? "", /Audio file might be corrupted/);
});

test("explains missing transcription setup and audio limits without downloading", async () => {
  const withoutKey = scriptedAdapter([voiceUpdate(1, 30)]);
  await withoutKey.start(async () => assert.fail("agent must not be called"));
  assert.deepEqual(withoutKey.sentTexts, [
    "I cannot listen to voice messages yet: transcription is not configured (set OPENAI_API_KEY). Please send it as text.",
  ]);

  const tooLong = scriptedAdapter(
    [voiceUpdate(1, 30, { duration: 900 }), voiceUpdate(2, 31, { file_size: 30 * 1_024 * 1_024 })],
    { openaiApiKey: "sk-test", maxAudioSeconds: 300, transcribe: async () => assert.fail("must not transcribe") },
  );
  await tooLong.start(async () => assert.fail("agent must not be called"));
  assert.deepEqual(tooLong.sentTexts, [
    "That voice message is too long to transcribe (15:00 min, limit 5:00 min).",
    "That voice message is too large to transcribe (30 MB, limit 20 MB).",
  ]);
  assert.equal(tooLong.downloads, 0);
});

/**
 * An adapter whose fetch serves one batch of updates, then stops polling once it is drained.
 * It answers sendMessage with increasing message ids starting at 500, serves file downloads,
 * and routes OpenAI calls to `transcribe`.
 */
function scriptedAdapter(updates, options = {}) {
  const { quoteOn, quote, transcribe, ...adapterOptions } = options;
  let updatesReturned = false;
  let nextMessageId = 500;
  const state = { sentTexts: [], downloads: 0 };
  const batch = updates.map((item) =>
    item.update_id === quoteOn
      ? { ...item, message: { ...item.message, quote: { text: quote } } }
      : item,
  );
  const adapter = new TelegramAdapter({
    botToken: "bot-token",
    bubbleDelayMs: 0,
    inputDebounceMs: 0,
    chatId: "123",
    pollTimeoutSeconds: 0,
    onError: () => {},
    ...adapterOptions,
    fetch: async (input, init) => {
      const url = String(input);
      if (url.startsWith("https://api.openai.com/")) return transcribe(input, init);
      if (url.includes("/file/botbot-token/")) {
        state.downloads += 1;
        return new Response(Uint8Array.from([0x4f, 0x67, 0x67, 0x53]), {
          status: 200,
          headers: { "content-type": "application/octet-stream" },
        });
      }
      const method = url.split("/").at(-1);
      const body = JSON.parse(String(init?.body));
      if (method === "sendMessage") {
        state.sentTexts.push(body.text);
        return jsonResponse({
          ok: true,
          result: { message_id: nextMessageId++, date: 1_700_000_100, chat: { id: 123 }, text: body.text },
        });
      }
      if (method === "sendChatAction") return jsonResponse({ ok: true, result: true });
      if (method === "getFile") {
        state.downloads += 1;
        return jsonResponse({ ok: true, result: { file_path: "voice/file_1.oga", file_size: 4 } });
      }
      if (updatesReturned) {
        await adapter.stop();
        return jsonResponse({ ok: true, result: [] });
      }
      updatesReturned = true;
      return jsonResponse({ ok: true, result: batch });
    },
  });
  return Object.defineProperties(adapter, {
    sentTexts: { get: () => state.sentTexts },
    downloads: { get: () => state.downloads },
  });
}

function replyUpdate(updateId, messageId, text, replyTo) {
  const base = update(updateId, messageId, text);
  return { ...base, message: { ...base.message, reply_to_message: replyTo } };
}

function voiceUpdate(updateId, messageId, { caption, duration = 4, file_size = 4 } = {}) {
  return {
    update_id: updateId,
    message: {
      message_id: messageId,
      date: 1_700_000_000,
      caption,
      voice: { file_id: `voice-${messageId}`, duration, mime_type: "audio/ogg", file_size },
      chat: { id: 123 },
      from: { id: 456 },
    },
  };
}

function update(updateId, messageId, text) {
  return {
    update_id: updateId,
    message: {
      message_id: messageId,
      date: 1_700_000_000,
      text,
      chat: { id: 123 },
      from: { id: 456 },
    },
  };
}

function photoUpdate(updateId, messageId, caption) {
  return {
    update_id: updateId,
    message: {
      message_id: messageId,
      date: 1_700_000_000,
      caption,
      photo: [{ file_id: `photo-${messageId}`, width: 100, height: 100 }],
      chat: { id: 123 },
      from: { id: 456 },
    },
  };
}

function albumUpdate(updateId, messageId, mediaGroupId, caption) {
  const base = photoUpdate(updateId, messageId, caption);
  return { ...base, message: { ...base.message, media_group_id: mediaGroupId } };
}

function jsonResponse(body) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}
