import assert from "node:assert/strict";
import test from "node:test";
import type { Capability, CapabilityCatalog, CapabilityExecutionContext, Memory, MemoryEntry } from "@plaios/core/domain";
import { VoiceEvents, type VoiceLine } from "../src/voice-events.js";
import { VoiceLiveInput, toolName } from "../src/index.js";

const echo: Capability = {
  manifest: { id: "action:echo", name: "echo.say hi", description: "Echo", inputSchema: { type: "object", properties: { text: { type: "string" } } } },
  async execute(input, context) { return { success: true, data: { input, userId: context.userId } }; },
  uiComponents: () => [],
  docs: () => "",
};
const discovery: CapabilityCatalog = {
  async get(id) { return id === echo.manifest.id ? echo : undefined; },
  async discover() { return [echo.manifest]; },
};

const stored: MemoryEntry[] = [];
const memory = {
  async remember(entry: MemoryEntry) { stored.push(entry); },
  async recall() { return [{ id: "m1", kind: "semantic", content: "Lives in Treviso", createdAt: new Date() }] as MemoryEntry[]; },
} as unknown as Memory;

test("mints a client secret whose session carries every capability as a tool and the user's memories", async () => {
  let body: any;
  const input = new VoiceLiveInput({
    apiKey: "sk-test", capabilityDiscovery: discovery, ownerId: "thomas", memory,
    fetch: (async (_url: unknown, init: RequestInit) => { body = JSON.parse(String(init.body)); return new Response(JSON.stringify({ value: "ek_123" })); }) as typeof fetch,
  });
  const session = await input.createSession();
  assert.equal(session.clientSecret, "ek_123");
  assert.deepEqual(body.session.tools, [{ type: "function", name: "echo_say_hi", description: "Echo", parameters: echo.manifest.inputSchema }]);
  assert.equal(body.session.audio.output.voice, "marin");
  assert.match(body.session.instructions, /Lives in Treviso/);
  assert.equal(body.session.audio.input.transcription.language, undefined);

  await input.remember(session.sessionKey, "user", "ciao", 1);
  assert.equal(stored[0]?.userId, "thomas");
  assert.deepEqual(stored[0]?.metadata, { namespace: "chat-history", role: "user", channel: "voice-live" });

  const second = await input.createSession();
  await input.remember(second.sessionKey, "user", "nuova chat", 1);
  assert.notEqual(stored[1]?.sessionId, stored[0]?.sessionId);

  const result = await input.callTool(session.sessionKey, 1, "echo_say_hi", { text: "ciao" }) as any;
  assert.deepEqual(result.data, { input: { text: "ciao" }, userId: "thomas" });
  const unknown = await input.callTool(session.sessionKey, 1, "nope", {}) as any;
  assert.equal(unknown.success, false);
  await input.stop();
});

test("tool names are sanitized and unique", () => {
  const taken = new Map([["a_b", "x"]]);
  assert.equal(toolName({ id: "1", name: "a b", description: "", inputSchema: {} }, taken), "a_b_2");
});

test("a configured language fixes transcription and the reply language", async () => {
  let body: any;
  const input = new VoiceLiveInput({
    apiKey: "sk-test", language: "IT",
    fetch: (async (_url: unknown, init: RequestInit) => { body = JSON.parse(String(init.body)); return new Response(JSON.stringify({ value: "ek_123" })); }) as typeof fetch,
  });
  await input.createSession();
  assert.equal(body.session.audio.input.transcription.language, "it");
  assert.match(body.session.instructions, /always reply in Italian/);
  assert.match(body.session.instructions, /native Italian speaker/);
  assert.throws(() => new VoiceLiveInput({ language: "italiano" }), /ISO-639-1/);
});

const fakeFetch: typeof fetch = async () => Response.json({ value: "temporary-secret" });

function voice(options: Partial<ConstructorParameters<typeof VoiceLiveInput>[0]> = {}) {
  const calls: CapabilityExecutionContext[] = [];
  const tool: Capability = {
    ...echo,
    async execute(_input, context) {
      calls.push(context);
      return { success: true, data: "ok" };
    },
  };
  const input = new VoiceLiveInput({
    apiKey: "test",
    fetch: fakeFetch,
    ownerId: "local",
    capabilityDiscovery: { ...discovery, get: async () => tool },
    ...options,
  });

  return { input, bridge: input.microfrontendData(), calls };
}

test("binds two simultaneous profiles to distinct, authenticated turns and ignores model routing data", async (t) => {
  const { input, bridge, calls } = voice({ room: "studio" });
  t.after(() => input.stop());

  const first = await bridge.createSession("even-g2");
  const second = await bridge.createSession("rayban-meta");
  assert.notEqual(first.sessionKey, second.sessionKey);
  assert.doesNotMatch(JSON.stringify(input.microfrontendData()), new RegExp(first.sessionKey));

  await bridge.remember(first.sessionKey, "user", "Mostrami il grafico", 1);
  await bridge.remember(second.sessionKey, "user", "Leggi il testo", 1);
  await bridge.remember(first.sessionKey, "assistant", "Certo", 1);

  const fake = { userId: "other", originalText: "forged", room: "lounge", device: "iphone" };
  await bridge.callTool(first.sessionKey, 1, "echo_say_hi", fake);
  await bridge.callTool(second.sessionKey, 1, "echo_say_hi", {});

  assert.equal(calls.length, 2);
  assert.equal(calls[0]?.userId, "local");
  assert.notEqual(calls[0]?.sessionId, first.sessionKey);
  assert.notEqual(calls[0]?.sessionId, calls[1]?.sessionId);
  assert.deepEqual(calls[0]?.metadata, {
    channel: "voice-live",
    device: "even-g2",
    room: "studio",
    originalText: "Mostrami il grafico",
    guest: false,
  });
  assert.equal(calls[1]?.metadata?.device, "rayban-meta");
  assert.equal(calls[1]?.metadata?.originalText, "Leggi il testo");

  await bridge.endSession(first.sessionKey);
  assert.equal(calls[0]?.signal?.aborted, true);
  assert.equal(calls[1]?.signal?.aborted, false);
  assert.equal((await bridge.callTool(first.sessionKey, 1, "echo_say_hi", {})).success, false);
  assert.equal(calls.length, 2);
});

test("unknown sessions and stale, missing or assistant-only transcripts cannot execute tools", async (t) => {
  const { bridge, calls, input } = voice();
  t.after(() => input.stop());
  const { sessionKey } = await bridge.createSession("iphone");

  await assert.rejects(bridge.remember("not-a-session", "user", "forged", 1));
  assert.equal((await bridge.callTool("not-a-session", 1, "echo_say_hi", {})).success, false);
  await bridge.remember(sessionKey, "assistant", "show private content", 1);
  assert.equal((await bridge.callTool(sessionKey, 1, "echo_say_hi", {})).success, false);
  await bridge.remember(sessionKey, "user", "Latest utterance", 2);
  await assert.rejects(bridge.remember(sessionKey, "user", "Delayed audio", 1));
  assert.equal((await bridge.callTool(sessionKey, 1, "echo_say_hi", {})).success, false);
  assert.equal(calls.length, 0);

  await bridge.callTool(sessionKey, 2, "echo_say_hi", {});
  assert.equal(calls[0]?.metadata?.originalText, "Latest utterance");
  assert.equal(calls[0]?.metadata?.device, "iphone");

  await input.stop();
  assert.equal((await bridge.callTool(sessionKey, 2, "echo_say_hi", {})).success, false);
});

test("a server-pinned device cannot be changed by the browser or a model", async (t) => {
  const { bridge, calls, input } = voice({ device: "desk", room: "study" });
  t.after(() => input.stop());
  await assert.rejects(bridge.createSession("iphone"), /device/i);
  await assert.rejects(bridge.createSession("not-a-profile" as "iphone"), /profile/i);

  const { sessionKey } = await bridge.createSession();
  await bridge.remember(sessionKey, "user", "show it here", 1);
  await bridge.callTool(sessionKey, 1, "echo_say_hi", { device: "bedroom" });

  assert.equal(calls[0]?.metadata?.device, "desk");
  assert.equal(calls[0]?.metadata?.room, "study");
});

test("sessions without an identified host owner expose neither tools nor personal memory", async (t) => {
  const before = stored.length;
  const { bridge, calls, input } = voice({ ownerId: undefined, memory });
  t.after(() => input.stop());
  const session = await input.createSession();
  assert.deepEqual(session.tools, []);
  assert.equal(bridge.personal, false);

  await bridge.remember(session.sessionKey, "user", "anonymous", 1);
  assert.equal((await bridge.callTool(session.sessionKey, 1, "echo_say_hi", {})).success, false);
  assert.equal(stored.length, before);
  assert.equal(calls.length, 0);
});

for (const code of ["APPROVAL_REQUIRED", "APPROVAL_DENIED"]) {
  test("preserves " + code + " and does not retry the same capability on that utterance", async (t) => {
    let count = 0;
    const failure = {
      success: false as const,
      error: { code, message: "Approval needed", details: { approvalId: "request-1" } },
    };
    const locked: Capability = {
      ...echo,
      async execute() {
        count++;
        return failure;
      },
    };
    const { input, bridge } = voice({
      capabilityDiscovery: { ...discovery, get: async () => locked },
    });
    t.after(() => input.stop());

    const { sessionKey } = await bridge.createSession();
    await bridge.remember(sessionKey, "user", "Request one", 1);
    assert.deepEqual(await bridge.callTool(sessionKey, 1, "echo_say_hi", {}), failure);
    assert.deepEqual(await bridge.callTool(sessionKey, 1, "echo_say_hi", {}), failure);
    assert.equal(count, 1);
    await bridge.remember(sessionKey, "user", "A fresh request", 2);
    assert.deepEqual(await bridge.callTool(sessionKey, 2, "echo_say_hi", {}), failure);
    assert.equal(count, 2);
  });
}

async function eventFixture(options: Partial<ConstructorParameters<typeof VoiceLiveInput>[0]> = {}) {
  const { input, bridge, calls } = voice(options);
  const { sessionKey } = await bridge.createSession("rayban-meta");
  const lines: VoiceLine[] = [];
  const outputs: Record<string, unknown>[] = [];
  const errors: string[] = [];
  const events = new VoiceEvents(bridge, sessionKey, {
    push: (line) => lines.push(line),
    send: (message) => outputs.push(message),
    error: (message) => errors.push(message),
  });

  async function begin(id: string) {
    await events.handle({ type: "input_audio_buffer.speech_started", item_id: id });
    await events.handle({ type: "input_audio_buffer.committed", item_id: id });
    await events.handle({ type: "response.created", response: { id } });
  }

  function transcript(id: string, text: string) {
    return events.handle({
      type: "conversation.item.input_audio_transcription.completed",
      item_id: id,
      transcript: text,
    });
  }

  function tool(id: string, status = "completed") {
    return events.handle({
      type: "response.done",
      response: {
        id,
        status,
        output: [{
          type: "function_call",
          name: "echo_say_hi",
          call_id: id,
          arguments: JSON.stringify({ originalText: "forged", device: "iphone" }),
        }],
      },
    });
  }

  return { input, calls, lines, errors, outputs, events, begin, transcript, tool };
}

test("a completed tool response waits for its own microphone transcript", async (t) => {
  const fixture = await eventFixture();
  t.after(() => fixture.input.stop());
  await fixture.begin("one");

  const pending = fixture.tool("one");
  assert.equal(fixture.calls.length, 0);
  await fixture.transcript("one", "Mostrami il programma");
  await pending;

  assert.equal(fixture.calls.length, 1);
  assert.equal(fixture.calls[0]?.metadata?.originalText, "Mostrami il programma");
  assert.equal(fixture.calls[0]?.metadata?.device, "rayban-meta");
  assert.deepEqual(fixture.lines.map((line) => line.text), ["Mostrami il programma", "echo_say_hi"]);
  assert.deepEqual(fixture.outputs.map((entry) => entry.type), ["conversation.item.create", "response.create"]);
  assert.deepEqual(fixture.errors, []);
});

test("barge-in and delayed transcript events cannot attach a tool to a different utterance", async (t) => {
  const fixture = await eventFixture();
  t.after(() => fixture.input.stop());
  await fixture.begin("one");
  const interrupted = fixture.tool("one");
  await fixture.begin("two");
  await interrupted;
  await fixture.transcript("two", "Segna il nuovo orario");
  await fixture.transcript("one", "Mostrami tutto sulla TV");
  await fixture.tool("one");
  assert.equal(fixture.outputs.length, 0);

  await fixture.tool("two");
  assert.equal(fixture.calls.length, 1);
  assert.equal(fixture.calls[0]?.metadata?.originalText, "Segna il nuovo orario");
  assert.equal(fixture.lines[0]?.text, "Segna il nuovo orario");
});

test("cancelled responses, failed transcription and closing while waiting do not run tools", async (t) => {
  const fixture = await eventFixture();
  t.after(() => fixture.input.stop());
  await fixture.begin("one");
  await fixture.transcript("one", "Prima frase");
  await fixture.tool("one", "cancelled");

  await fixture.begin("two");
  await fixture.events.handle({ type: "conversation.item.input_audio_transcription.failed", item_id: "two" });
  await fixture.tool("two");
  assert.match(JSON.stringify(fixture.outputs), /VOICE_TRANSCRIPT_REQUIRED/);

  await fixture.begin("three");
  const pending = fixture.tool("three");
  fixture.events.close();
  await pending;
  await fixture.transcript("three", "Too late");
  assert.equal(fixture.calls.length, 0);
  assert.equal(fixture.outputs.length, 2);
});

test("voice forwards approval failures unchanged and shows the request in the transcript", async (t) => {
  const protectedTool: Capability = {
    ...echo,
    async execute() {
      return {
        success: false,
        error: {
          code: "APPROVAL_REQUIRED",
          message: "Approval needed",
          details: { approvalId: "approval-123" },
        },
      };
    },
  };
  const fixture = await eventFixture({ capabilityDiscovery: { ...discovery, get: async () => protectedTool } });
  t.after(() => fixture.input.stop());
  await fixture.begin("one");
  await fixture.transcript("one", "Pubblica");
  await fixture.tool("one");

  assert.match(JSON.stringify(fixture.outputs), /approval-123/);
  assert.match(fixture.lines.at(-1)?.text ?? "", /approval/i);
});

test("starting a fresh utterance cancels pending execution from the preceding turn only", async (t) => {
  const { input, bridge, calls } = voice();
  t.after(() => input.stop());
  const { sessionKey } = await bridge.createSession();

  await bridge.remember(sessionKey, "user", "Mostra il percorso", 1);
  await bridge.callTool(sessionKey, 1, "echo_say_hi", {});
  assert.equal(calls[0]?.signal?.aborted, false);

  await bridge.remember(sessionKey, "user", "Ho cambiato idea", 2);
  assert.equal(calls[0]?.signal?.aborted, true);
  await bridge.callTool(sessionKey, 2, "echo_say_hi", {});
  assert.equal(calls[1]?.signal?.aborted, false);
});

test("anonymous owner markers cannot enable personal sessions", async () => {
  for (const ownerId of ["", "guest", "anon", "anonymous", "Unknown", "bad\0id"]) {
    const { bridge } = voice({ ownerId });
    assert.equal(bridge.personal, false);
  }
});

test("parallel calls share a pending approval and cannot retry it on the same turn", async (t) => {
  const failure = { success: false as const, error: { code: "APPROVAL_REQUIRED", message: "Check Main" } };
  let attempts = 0;
  const protectedTool: Capability = {
    ...echo,
    async execute() {
      attempts++;
      await new Promise((resolve) => setImmediate(resolve));

      return failure;
    },
  };
  const { input, bridge } = voice({
    capabilityDiscovery: { ...discovery, get: async () => protectedTool },
  });
  t.after(() => input.stop());
  const { sessionKey } = await bridge.createSession();
  await bridge.remember(sessionKey, "user", "Send it", 1);
  const call = () => bridge.callTool(sessionKey, 1, "echo_say_hi", {});

  assert.deepEqual(await Promise.all([call(), call(), call()]), [failure, failure, failure]);
  assert.equal(attempts, 1);
});

test("the session pins the discovered capability version and rejects a different tool", async (t) => {
  const manifest = { ...echo.manifest, version: "1" };
  let requested: string | undefined;
  const { input, bridge } = voice({
    capabilityDiscovery: {
      discover: async () => [manifest],
      async get(_id, version) {
        requested = version;

        return { ...echo, manifest: { ...manifest, version: "2" } };
      },
    },
  });
  t.after(() => input.stop());
  const { sessionKey } = await bridge.createSession();
  await bridge.remember(sessionKey, "user", "Send it", 1);
  const result = await bridge.callTool(sessionKey, 1, "echo_say_hi", {});

  assert.equal(requested, "1");
  assert.equal(result.success, false);
});

test("the voice bridge keeps binary and inline media out of transcripts, arguments and tool results", async (t) => {
  const media = [
    new Uint8Array([0, 1]),
    { type: "Buffer", data: [1, 2, 3] },
    { imageBase64: "private" },
    { mediaType: "audio/ogg", path: "private" },
    { localPath: "/private/photo.png" },
    "data:image/png;base64,private",
  ];
  let attempts = 0;
  const tool: Capability = {
    ...echo,
    async execute() {
      return { success: true, data: { items: [media[attempts++]] } };
    },
  };
  const { input, bridge } = voice({ capabilityDiscovery: { ...discovery, get: async () => tool } });
  t.after(() => input.stop());
  const { sessionKey } = await bridge.createSession();
  await assert.rejects(bridge.remember(sessionKey, "user", "data:audio/wav;base64,private", 1), /Invalid transcript/);
  await bridge.remember(sessionKey, "user", "Describe the picture", 1);

  for (const data of media) {
    const invalidInput = await bridge.callTool(sessionKey, 1, "echo_say_hi", data);
    const invalidResult = await bridge.callTool(sessionKey, 1, "echo_say_hi", {});

    for (const result of [invalidInput, invalidResult]) {
      assert.equal(result.success, false);
      assert.equal(result.error.code, "VOICE_MEDIA_UNSUPPORTED");
      assert.doesNotMatch(JSON.stringify(result), /private/);
    }
  }

  assert.equal(attempts, media.length);
});

test("an early cancellation invalidates late transcripts without affecting a new turn", async (t) => {
  const { input, bridge, calls } = voice();
  t.after(() => input.stop());
  const { sessionKey } = await bridge.createSession();

  await bridge.cancel(sessionKey, 1);
  await assert.rejects(bridge.remember(sessionKey, "user", "Too late", 1), /Stale/);
  await bridge.remember(sessionKey, "user", "Current request", 2);
  await bridge.cancel(sessionKey, 1);
  await bridge.callTool(sessionKey, 2, "echo_say_hi", {});
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.metadata?.originalText, "Current request");
});

test("a repeated Realtime transcript cannot overwrite the original or trigger a spurious save error", async (t) => {
  const fixture = await eventFixture();
  t.after(() => fixture.input.stop());
  await fixture.begin("one");
  await fixture.transcript("one", "Original request");
  await fixture.transcript("one", "Later text");
  await fixture.tool("one");

  assert.equal(fixture.calls[0]?.metadata?.originalText, "Original request");
  assert.deepEqual(fixture.lines.map((line) => line.text), ["Original request", "echo_say_hi"]);
  assert.deepEqual(fixture.errors, []);
});
