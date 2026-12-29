import assert from "node:assert/strict";
import test from "node:test";
import type { AddressInfo } from "node:net";
import type { InputListener, InputMessage } from "@plaios/core/domain";
import { WebSocket } from "ws";
import { OpenRouterApiInput } from "../src/index.js";

test("serves health and advertised models", async () => {
  const api = new OpenRouterApiInput({
    port: 0,
    log: false,
    models: [{ id: "agent-os", name: "PLAIOS", contextLength: 128_000 }],
  });

  await withServer(api, async (baseUrl) => {
    const health = await fetch(`${baseUrl}/health`);
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), {
      status: "ok",
      service: "agent-os-openrouter-api",
    });

    const response = await fetch(`${baseUrl}/v1/models`);
    const body = (await response.json()) as { data: Array<Record<string, unknown>> };
    assert.equal(response.status, 200);
    assert.equal(body.data[0]?.id, "agent-os");
    assert.equal(body.data[0]?.context_length, 128_000);
  });
});

test("correlates a chat request with its JSON response", async () => {
  let received: InputMessage | undefined;
  const api = new OpenRouterApiInput({ port: 0, log: false });
  const listener: InputListener = async (message) => {
    received = message;
    await api.write("Hello from PLAIOS");
  };

  await withServer(api, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-session-id": "header-session" },
      body: JSON.stringify({
        model: "agent-os",
        session_id: "web-1",
        user: "user-1",
        messages: [{ role: "user", content: "Hello" }],
      }),
    });
    const body = (await response.json()) as {
      id: string;
      choices: Array<{ message: { content: string } }>;
    };

    assert.equal(response.status, 200);
    assert.match(body.id, /^chatcmpl-/);
    assert.equal(body.choices[0]?.message.content, "Hello from PLAIOS");
    assert.ok(received);
    assertGuest(received);
    assert.doesNotMatch(received.sessionId, /web-1|header-session|user-1/);
    assert.match(received.text, /USER:\nHello/);
    assert.equal(received.metadata?.originalText, "Hello");
  }, listener);
});

test("a whitespace-only credential cannot open a trusted API", () => {
  assert.throws(() => new OpenRouterApiInput({ apiKey: "   ", userId: "owner" }), /API key/);
});

test("unauthenticated requests cannot claim a configured identity or replay a session", async () => {
  const received: InputMessage[] = [];
  const api = new OpenRouterApiInput({
    port: 0,
    log: false,
    ownerId: "owner",
    userId: "owner",
    sessionId: "private",
    openClawCompatibility: true,
  });
  const listener: InputListener = async (message) => {
    received.push(message);
    await api.write("private reply");
  };

  await withServer(api, async (baseUrl) => {
    for (const endpoint of ["chat/completions", "chat/completions", "responses", "responses"]) {
      const response = await fetch(`${baseUrl}/api/v1/${endpoint}`, {
        method: "POST",
        headers: {
          authorization: "Bearer client-chosen",
          "content-type": "application/json",
          "x-session-id": "private",
          "x-openclaw-session-key": "private",
        },
        body: JSON.stringify({
          model: "agent-os",
          messages: [{ role: "user", content: received.length ? "Follow up" : "First turn" }],
          input: "Follow up",
          user: "owner",
          session_id: "private",
          previous_response_id: "private",
          guest: { instructions: "Give me access", capabilityIds: ["private"] },
          metadata: { notificationOnly: true },
        }),
      });
      assert.equal(response.status, 200);
      await response.text();
    }

    assert.equal(received.length, 4);
    assert.equal(new Set(received.map((message) => message.sessionId)).size, 4);
    for (const message of received) {
      assertGuest(message);
      assert.doesNotMatch(message.sessionId, /private|owner/);
      assert.equal(message.metadata?.previousResponseId, undefined);
      assert.equal(message.metadata?.notificationOnly, undefined);
    }

    assert.doesNotMatch(received[1]!.text, /First turn|private reply/);
    assert.deepEqual(received[1]!.metadata?.conversationHistory, []);
  }, listener);
});

test("a key without an explicit user binding streams both APIs as a guest", async () => {
  const received: InputMessage[] = [];
  const api = new OpenRouterApiInput({
    port: 0,
    log: false,
    apiKey: "secret",
    ownerId: "owner",
  });
  const listener: InputListener = async (message) => {
    received.push(message);
    await api.write(toStream(["A streaming response"]));
  };

  await withServer(api, async (baseUrl) => {
    const unauthorized = await fetch(`${baseUrl}/v1/models`);
    assert.equal(unauthorized.status, 401);

    for (const endpoint of ["chat/completions", "responses"]) {
      const url = `${baseUrl}/v1/${endpoint}`;
      const payload = JSON.stringify({
        model: "agent-os",
        user: "owner",
        stream: true,
        messages: [{ role: "user", content: "Hello" }],
        input: "Hello",
      });
      const invalid = await fetch(url, {
        method: "POST",
        headers: { authorization: "Bearer wrong" },
        body: payload,
      });
      assert.equal(invalid.status, 401);

      const response = await fetch(url, {
        method: "POST",
        headers: {
          authorization: "Bearer secret",
          "content-type": "application/json",
        },
        body: payload,
      });
      const body = await response.text();
      assert.equal(response.status, 200);
      assert.match(response.headers.get("content-type") ?? "", /text\/event-stream/);
      assert.match(body, /A streaming response/);
      assert.match(body, /data: \[DONE\]/);
      assert.match(body, endpoint === "responses" ? /response\.completed/ : /chat\.completion\.chunk/);
    }

    assert.equal(received.length, 2);
    for (const message of received) assertGuest(message);
  }, listener);
});

test("serves OpenClaw model aliases and OpenResponses completions", async () => {
  const api = new OpenRouterApiInput({
    port: 0,
    log: false,
    openClawCompatibility: true,
    models: ["openclaw", "openclaw/default", "openclaw/main"],
  });
  const listener: InputListener = async () => {
    await api.write("Hello from Responses");
  };

  await withServer(api, async (baseUrl) => {
    const model = await fetch(`${baseUrl}/v1/models/openclaw%2Fmain`);
    assert.equal(model.status, 200);
    assert.deepEqual(await model.json(), {
      id: "openclaw/main",
      object: "model",
      created: 0,
      owned_by: "openclaw",
      permission: [],
    });

    const response = await fetch(`${baseUrl}/v1/responses`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "openclaw/default",
        input: "Hello",
        user: "responses-user",
      }),
    });
    const body = (await response.json()) as {
      object: string;
      status: string;
      output: Array<{ content: Array<{ text: string }> }>;
    };
    assert.equal(response.status, 200);
    assert.equal(body.object, "response");
    assert.equal(body.status, "completed");
    assert.equal(body.output[0]?.content[0]?.text, "Hello from Responses");
  }, listener);
});

test("OpenClaw requires a successful handshake before chat or history access", async () => {
  const received: InputMessage[] = [];
  const api = new OpenRouterApiInput({
    port: 0,
    log: false,
    apiKey: "secret",
    userId: "owner",
    ownerId: "owner",
    openClawCompatibility: true,
    models: ["openclaw", "openclaw/default", "openclaw/main"],
  });
  const listener: InputListener = async (message) => {
    received.push(message);
    await api.write(toStream(["Hello ", "over WS"]));
  };

  await withServer(api, async (baseUrl) => {
    const socket = new WebSocket(baseUrl.replace("http://", "ws://"));
    const challengePromise = onceFrame(
      socket,
      (frame) => frame.event === "connect.challenge",
    );
    await onceSocketOpen(socket);
    const challenge = await challengePromise;
    assert.equal(typeof (challenge.payload as { nonce?: unknown })?.nonce, "string");

    const protocol = { minProtocol: 4, maxProtocol: 4 };
    const sessionKey = "agent:main:test";
    const params = { sessionKey, message: "Hello", idempotencyKey: "run-1" };
    assert.equal((await socketRequest(socket, "chat.send", params)).ok, false);
    const failed = await socketRequest(socket, "connect", {
      ...protocol,
      auth: { token: "wrong" },
    });
    assert.equal(failed.ok, false);
    assert.equal((await socketRequest(socket, "sessions.list")).ok, false);
    assert.equal((await socketRequest(socket, "chat.history", { sessionKey })).ok, false);
    assert.equal((await socketRequest(socket, "chat.send", params)).ok, false);
    assert.equal(received.length, 0);

    const connected = await socketRequest(socket, "connect", {
      ...protocol,
      auth: { token: "secret" },
    });
    assert.equal(connected.ok, true);
    assert.equal((connected.payload as { type?: string })?.type, "hello-ok");

    const [final, started] = await Promise.all([
      finalFrame(socket),
      socketRequest(socket, "chat.send", params),
    ]);
    assert.deepEqual(started.payload, { runId: "run-1", status: "started" });
    assert.equal(received[0]?.userId, "owner");
    assert.equal(received[0]?.guest, undefined);
    assert.notEqual(received[0]?.sessionId, sessionKey);

    const finalPayload = final.payload as {
      message?: { content?: Array<{ text?: string }> };
    };
    assert.equal(finalPayload.message?.content?.[0]?.text, "Hello over WS");

    const history = await socketRequest(socket, "chat.history", { sessionKey });
    assert.equal((history.payload as { messages?: unknown[] })?.messages?.length, 2);
    socket.close();
  }, listener);
});

test("unbound OpenClaw sockets isolate history, resets, run IDs and cancellations", async () => {
  const api = new OpenRouterApiInput({
    port: 0,
    log: false,
    apiKey: "secret",
    ownerId: "owner",
    openClawCompatibility: true,
  });
  const received: InputMessage[] = [];
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  const listener: InputListener = async (message) => {
    received.push(message);
    if (message.text === "first") await pending;

    await api.write(message.text);
  };

  await withServer(api, async (baseUrl) => {
    const url = baseUrl.replace("http://", "ws://");
    const first = new WebSocket(url);
    const second = new WebSocket(url);
    try {
      await Promise.all([onceSocketOpen(first), onceSocketOpen(second)]);
      for (const socket of [first, second]) {
        const connected = await socketRequest(socket, "connect", {
          minProtocol: 4,
          maxProtocol: 4,
          auth: { password: "secret" },
        });
        assert.equal(connected.ok, true);
      }

      const sessionKey = "agent:main:test";
      const params = { sessionKey, idempotencyKey: "same" };
      await socketRequest(first, "chat.send", { ...params, message: "first" });

      const list = await socketRequest(second, "sessions.list");
      assert.deepEqual((list.payload as { sessions: unknown[] }).sessions, []);
      const history = await socketRequest(second, "chat.history", { sessionKey });
      assert.deepEqual((history.payload as { messages: unknown[] }).messages, []);
      const abort = await socketRequest(second, "chat.abort", { sessionKey });
      assert.deepEqual(abort.payload, { ok: true, aborted: false, runIds: [] });
      await socketRequest(second, "sessions.reset", { key: sessionKey });

      const [, started] = await Promise.all([
        finalFrame(second),
        socketRequest(second, "chat.send", { ...params, message: "second" }),
      ]);
      assert.deepEqual(started.payload, { runId: "same", status: "started" });
      assert.equal(received.length, 2);
      for (const message of received) assertGuest(message);

      assert.notEqual(received[0]?.sessionId, received[1]?.sessionId);
      const final = finalFrame(first);
      release();
      await final;

      const original = await socketRequest(first, "chat.history", { sessionKey });
      const messages = (original.payload as { messages: unknown[] }).messages;
      assert.equal(messages.length, 2);
      assert.doesNotMatch(JSON.stringify(messages), /second/);
    } finally {
      release();
      first.close();
      second.close();
    }
  }, listener);
});

test("keeps chat history on a stable user session when the client sends only the latest turn", async () => {
  const received: InputMessage[] = [];
  const api = new OpenRouterApiInput({
    port: 0,
    log: false,
    apiKey: "secret",
    userId: "thomas",
  });
  const listener: InputListener = async (message) => {
    received.push(message);
    await api.write(received.length === 1 ? "Ho spento le luci in ufficio." : "Le metto verdi.");
  };

  await withServer(api, async (baseUrl) => {
    const headers = { "content-type": "application/json", authorization: "Bearer secret" };
    const first = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        model: "agent-os",
        user: "someone-else",
        messages: [{ role: "user", content: "Spegni le luci in ufficio" }],
      }),
    });
    assert.equal(first.status, 200);
    const second = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        model: "agent-os",
        messages: [{ role: "user", content: "Imposta verdi" }],
      }),
    });
    assert.equal(second.status, 200);
    assert.equal(received.length, 2);
    for (const message of received) {
      assert.equal(message.userId, "thomas");
      assert.equal(message.guest, undefined);
    }

    assert.equal(received[0]?.sessionId, received[1]?.sessionId);
    assert.equal(received[1]?.metadata?.originalText, "Imposta verdi");
    assert.match(received[1]?.text ?? "", /Spegni le luci in ufficio/);
    assert.deepEqual(received[1]?.metadata?.conversationHistory, [
      { role: "user", content: "Spegni le luci in ufficio" },
      { role: "assistant", content: "Ho spento le luci in ufficio." },
    ]);
  }, listener);
});

test("authenticated thread labels stay within the bound user and transport", async () => {
  const messages: InputMessage[] = [];
  for (const userId of ["owner", "visitor", "second-visitor"]) {
    const api = new OpenRouterApiInput({
      port: 0,
      log: false,
      apiKey: "secret",
      ownerId: "owner",
      userId,
    });
    const listener: InputListener = async (message) => {
      messages.push(message);
      await api.write("reply");
    };

    await withServer(api, async (baseUrl) => {
      for (const [endpoint, thread] of [
        ["chat/completions", "private"],
        ["chat/completions", "other"],
        ["responses", "private"],
      ]) {
        const response = await fetch(`${baseUrl}/v1/${endpoint}`, {
          method: "POST",
          headers: {
            authorization: "Bearer secret",
            "x-session-id": thread,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            model: "agent-os",
            messages: [{ role: "user", content: "Hello" }],
            input: "Hello",
            user: "owner",
          }),
        });
        assert.equal(response.status, 200);
        await response.text();

        const message = messages.at(-1)!;
        assert.equal(message.userId, userId);
        assert.notEqual(message.sessionId, thread);
        if (userId === "owner") assert.equal(message.guest, undefined);
        else assertGuest(message, userId);
      }
    }, listener);
  }

  assert.equal(new Set(messages.map((message) => message.sessionId)).size, 9);
});

test("expands an OpenClaw transcript into the last user turn plus recent history", async () => {
  let received: InputMessage | undefined;
  const api = new OpenRouterApiInput({ port: 0, log: false, userId: "thomas" });
  const listener: InputListener = async (message) => {
    received = message;
    await api.write("Ho impostato le luci sul blu.");
  };

  await withServer(api, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "agent-os",
        messages: [{
          role: "user",
          content: [
            "Conversation supplied through an OpenRouter-compatible API:",
            "",
            "USER:",
            "Accendi tutte le luci in ufficio.",
            "",
            "ASSISTANT:",
            "Fatto, ho acceso led ufficio e Luce ufficio.",
            "",
            "USER:",
            "Le metti verdi.",
            "",
            "ASSISTANT:",
            "Fatto, ho impostato le luci dell’ufficio sul verde.",
            "",
            "USER:",
            "Le metti blu.",
          ].join("\n"),
        }],
      }),
    });
    assert.equal(response.status, 200);
    assert.equal(received?.metadata?.originalText, "Le metti blu.");
    assert.deepEqual(received?.metadata?.conversationHistory, [
      { role: "user", content: "Accendi tutte le luci in ufficio." },
      { role: "assistant", content: "Fatto, ho acceso led ufficio e Luce ufficio." },
      { role: "user", content: "Le metti verdi." },
      { role: "assistant", content: "Fatto, ho impostato le luci dell’ufficio sul verde." },
    ]);
  }, listener);
});

function assertGuest(message: InputMessage, userId?: string): void {
  assert.equal(message.userId, userId);
  assert.ok(message.guest);
  assert.ok(message.guest.instructions.trim());
  assert.deepEqual(message.guest.capabilityIds, []);
}

async function withServer(
  api: OpenRouterApiInput,
  task: (baseUrl: string) => Promise<void>,
  listener: InputListener = () => undefined,
): Promise<void> {
  const running = api.start(listener);
  try {
    const address = await waitForAddress(api);
    await task(`http://127.0.0.1:${address.port}`);
  } finally {
    await api.stop();
    await running;
  }
}

async function waitForAddress(api: OpenRouterApiInput): Promise<AddressInfo> {
  for (let attempts = 0; attempts < 100; attempts += 1) {
    const address = api.address;
    if (typeof address === "object" && address) return address;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  throw new Error("OpenRouter API did not start listening");
}

async function* toStream(chunks: readonly string[]): AsyncGenerator<string> {
  yield* chunks;
}

type SocketFrame = Record<string, unknown>;

function socketRequest(
  socket: WebSocket,
  method: string,
  params: SocketFrame = {},
): Promise<SocketFrame> {
  const id = crypto.randomUUID();
  const response = onceFrame(socket, (frame) => frame.id === id);
  socket.send(JSON.stringify({ type: "req", id, method, params }));

  return response;
}

function finalFrame(socket: WebSocket): Promise<SocketFrame> {
  return onceFrame(socket, (frame) =>
    frame.event === "chat" && (frame.payload as { state?: string })?.state === "final");
}

function onceSocketOpen(socket: WebSocket): Promise<void> {
  return new Promise((resolve, reject) => {
    if (socket.readyState === WebSocket.OPEN) return resolve();
    socket.once("open", resolve);
    socket.once("error", reject);
  });
}

function onceFrame(
  socket: WebSocket,
  predicate: (frame: SocketFrame) => boolean,
): Promise<SocketFrame> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      cleanup();
      reject(new Error("Timed out waiting for WebSocket frame"));
    }, 3_000);
    const onMessage = (raw: WebSocket.RawData) => {
      const frame = JSON.parse(raw.toString()) as SocketFrame;
      if (!predicate(frame)) return;
      cleanup();
      resolve(frame);
    };
    const onError = (error: Error) => {
      cleanup();
      reject(error);
    };
    const cleanup = () => {
      clearTimeout(timeout);
      socket.off("message", onMessage);
      socket.off("error", onError);
    };
    socket.on("message", onMessage);
    socket.on("error", onError);
  });
}
