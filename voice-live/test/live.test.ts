import assert from "node:assert/strict";
import { test } from "node:test";
import type {
  Capability,
  CapabilityExecutionContext,
  Memory,
  MemoryEntry,
} from "@plaios/core/domain";
import { VoiceLiveInput, type VoiceLiveInputOptions } from "../src/index.js";
import { LiveEvents } from "../src/live-events.js";
import type { VoiceLine } from "../src/voice-events.js";

const sdp = "v=0\r\n";
const fetchLive: typeof fetch = async () => Response.json({ transport: { sdp } });

function live(options: VoiceLiveInputOptions = {}) {
  const calls: CapabilityExecutionContext[] = [];
  const prompts: string[] = [];
  const saved: MemoryEntry[] = [];
  const tool: Capability = {
    manifest: { id: "display", name: "test.show", description: "Test", inputSchema: {} },
    docs: () => "",
    uiComponents: () => [],
    async execute(_args, context) {
      calls.push(context);

      return { success: true, data: "shown" };
    },
  };
  const input = new VoiceLiveInput({
    model: "gpt-live-1.2",
    language: "it",
    ownerId: "host-owner",
    room: "study",
    apiKey: "test",
    fetch: fetchLive,
    memory: {
      recall: async () => [],
      remember: async (entry: MemoryEntry) => { saved.push(entry); },
    } as unknown as Memory,
    capabilityDiscovery: {
      discover: async () => [tool.manifest],
      get: async (id) => id === tool.manifest.id ? tool : undefined,
    },
    system2: {
      async processWithFunctions(text, tools, options) {
        prompts.push(String(text));
        assert.match(String(options?.instructions), /confirmed result/);
        assert.equal(tools.length, 1);
        assert.equal(tools[0]?.name, "test_show");
        const forged = { userId: "other", device: "iphone", originalText: "forged" };
        await tools[0]!.execute(forged, { callId: "model-id" });

        return { type: "text", text: "Fatto." };
      },
    },
    ...options,
  });

  return { input, bridge: input.microfrontendData(), calls, prompts, saved };
}

test("GPT-Live delegates only the latest authenticated transcript and isolates sessions, devices and context", async (t) => {
  const { input, bridge, calls, prompts, saved } = live();
  t.after(() => input.stop());
  const first = (await bridge.connectLive(sdp, "rayban-meta")).sessionKey;
  const second = (await bridge.connectLive(sdp, "even-g2")).sessionKey;

  await assert.rejects(bridge.delegate("fake", 1, "id"));
  await assert.rejects(bridge.delegate(first, 1, "id"));
  await bridge.remember(first, "assistant", "Private context", 1);
  await assert.rejects(bridge.delegate(first, 1, "id"));
  await bridge.remember(first, "user", "Mostrami il programma", 1);
  await bridge.remember(second, "user", "Mostrami la lista", 1);
  await assert.rejects(bridge.delegate(first, 1, ""));
  assert.equal((await bridge.callTool(first, 1, "test_show", {})).success, false);
  assert.equal(calls.length, 0);

  const result = await bridge.delegate(first, 1, "job");
  assert.deepEqual(result, { answer: "Fatto.", calls: ["test_show"] });
  await assert.rejects(bridge.delegate(first, 1, "other-job"), /repeated/);
  await bridge.delegate(second, 1, "job");
  assert.equal(calls.length, 2);
  assert.equal(calls[0]?.userId, "host-owner");
  assert.notEqual(calls[0]?.sessionId, first);
  assert.notEqual(calls[0]?.sessionId, calls[1]?.sessionId);
  assert.equal(calls[0]?.sessionId, saved[1]?.sessionId);
  assert.equal(calls[1]?.sessionId, saved[2]?.sessionId);
  assert.deepEqual(calls[0]?.metadata, {
    originalText: "Mostrami il programma",
    channel: "voice-live",
    device: "rayban-meta",
    room: "study",
    guest: false,
  });
  assert.equal(calls[1]?.metadata?.device, "even-g2");
  assert.match(prompts[0]!, /Private context/);
  assert.doesNotMatch(prompts[1]!, /Private context|programma/);
  assert.ok(!JSON.stringify(prompts).includes(first));

  await bridge.remember(first, "user", "Altro", 2);
  await assert.rejects(bridge.delegate(first, 1, "late"));
  await assert.rejects(bridge.delegate(first, 2, "job"), /repeated/);
  await bridge.cancel(first, 2);
  await assert.rejects(bridge.delegate(first, 2, "cancelled"));
  await bridge.endSession(first);
  await assert.rejects(bridge.delegate(first, 2, "ended"));
  assert.equal(calls.length, 2);
});

test("GPT-Live anonymous sessions never discover, recall, dispatch, or inherit personal instructions", async () => {
  for (const ownerId of [undefined, "guest", "anonymous", "plaios-session:temporary"]) {
    const { input, bridge, saved, prompts } = live({
      ownerId,
      instructions: "Personal instructions",
      fetch: async (_url, init) => {
        assert.doesNotMatch(String(init?.body), /Personal instructions|Delegate actions/);

        return Response.json({ transport: { sdp } });
      },
      capabilityDiscovery: { discover: async () => assert.fail(), get: async () => assert.fail() },
      memory: { recall: async () => assert.fail(), remember: async () => assert.fail() } as unknown as Memory,
    });

    assert.equal(bridge.personal, false);
    const { sessionKey } = await bridge.connectLive(sdp);
    await bridge.remember(sessionKey, "user", "Show my data", 1);
    await assert.rejects(bridge.delegate(sessionKey, 1, "job"), /identified/);
    assert.deepEqual([saved, prompts], [[], []]);
    await input.stop();
  }
});

test("Live rejects spoofed device profiles and never runs a tool before the transcript has saved", async (t) => {
  const { input, bridge, calls } = live({
    device: "desk",
    memory: {
      recall: async () => [],
      remember: async () => { throw new Error("offline"); },
    } as unknown as Memory,
  });
  t.after(() => input.stop());
  await assert.rejects(bridge.connectLive(sdp, "iphone"), /pinned/);
  await assert.rejects(bridge.connectLive(sdp, "forged" as "iphone"), /profile/);
  const { sessionKey } = await bridge.connectLive(sdp);
  await assert.rejects(bridge.remember(sessionKey, "user", "Show me", 1));
  await assert.rejects(bridge.delegate(sessionKey, 1, "job"), /transcript/);
  assert.equal(calls.length, 0);
});

for (const code of ["APPROVAL_REQUIRED", "APPROVAL_DENIED"]) {
  test("Live preserves " + code + " even if System 2 retries and claims success", async (t) => {
    let count = 0;
    const failure = {
      success: false as const,
      error: { code, message: "Approval", details: { approvalId: "a1" } },
    };
    const tool: Capability = {
      manifest: { id: "locked", name: "restricted", description: "", inputSchema: {} },
      async execute() {
        count++;

        return failure;
      },
      docs: () => "",
      uiComponents: () => [],
    };
    const { input, bridge } = live({
      capabilityDiscovery: { discover: async () => [tool.manifest], get: async () => tool },
      system2: {
        async processWithFunctions(_text, tools) {
          for (const callId of ["one", "two"]) {
            assert.deepEqual(await tools[0]!.execute({}, { callId }), failure);
          }

          return { type: "text", text: "Done!" };
        },
      },
    });
    t.after(() => input.stop());
    const { sessionKey } = await bridge.connectLive(sdp);
    await bridge.remember(sessionKey, "user", "Send it", 1);
    const result = await bridge.delegate(sessionKey, 1, "job");
    assert.equal(count, 1);
    assert.deepEqual(result.approval, failure);
    assert.deepEqual(result.calls, ["restricted"]);
    assert.match(result.answer, /approval/i);
    assert.doesNotMatch(result.answer, /Done!/);
  });
}

test("closing one session aborts only its outstanding model and stops late tool attempts", async (t) => {
  const signals: AbortSignal[] = [];
  const { input, bridge, calls } = live({
    system2: {
      async processWithFunctions(_text, tools, options) {
        const signal = options!.signal!;
        signals.push(signal);
        await new Promise((resolve) => setImmediate(resolve));
        await tools[0]!.execute({}, { callId: "delayed" });

        return { type: "stream", stream: (async function* () { yield "Fa"; yield "tto."; })() };
      },
    },
  });
  t.after(() => input.stop());
  const first = (await bridge.connectLive(sdp)).sessionKey;
  const second = (await bridge.connectLive(sdp)).sessionKey;
  await bridge.remember(first, "user", "Original", 1);
  await bridge.remember(second, "user", "Other session", 1);
  const cancelled = assert.rejects(bridge.delegate(first, 1, "job"));
  const active = bridge.delegate(second, 1, "job");
  await bridge.endSession(first);
  assert.equal(signals[0]?.aborted, true);
  assert.equal(signals[1]?.aborted, false);
  await cancelled;
  assert.equal((await active).answer, "Fatto.");
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.metadata?.originalText, "Other session");
});

async function eventsFixture(options: VoiceLiveInputOptions = {}) {
  const fixture = live(options);
  const { sessionKey } = await fixture.bridge.connectLive(sdp);
  const lines: VoiceLine[] = [];
  const messages: Record<string, unknown>[] = [];
  const errors: string[] = [];
  const events = new LiveEvents(fixture.bridge, sessionKey, {
    push: (line) => lines.push(line),
    send: (message) => messages.push(message),
    error: (error) => errors.push(error),
  });

  function user(delta: string, start_ms?: number, end_ms?: number) {
    return events.handle({ type: "session.input_transcript.delta", delta, start_ms, end_ms });
  }

  function delegate(id: string, offset_ms?: number) {
    return events.handle({ type: "session.delegation.created", delegation: { id }, offset_ms });
  }

  return { ...fixture, lines, messages, errors, events, user, delegate };
}

test("overlapping speech and late words stay in the same request, without duplicate actions", async (t) => {
  const fixture = await eventsFixture();
  t.after(() => fixture.input.stop());
  await fixture.user("Spegni le luci in sal", 0, 1000);
  const job = fixture.delegate("job", 1800);
  await fixture.events.handle({ type: "session.output_transcript.delta", delta: "Mmh", end_ms: 1200 });
  await fixture.user("otto, non in cucina.", 1000, 1800);
  await fixture.delegate("job", 1800);
  await job;
  await fixture.delegate("duplicate", 1800);
  assert.deepEqual(fixture.errors, []);
  assert.equal(fixture.calls.length, 1);
  assert.equal(fixture.calls[0]?.metadata?.originalText, "Spegni le luci in salotto, non in cucina.");
  assert.deepEqual(fixture.messages[0], {
    type: "session.commentary.append",
    delegation_id: "job",
    content: "Fatto.",
  });
  assert.match(String(fixture.messages[1]?.content), /repeat/);
  await fixture.events.close();
  assert.deepEqual(fixture.lines.map((line) => line.role), ["user", "tool", "assistant"]);
  assert.deepEqual(fixture.saved.map((entry) => entry.content), ["Spegni le luci in salotto, non in cucina.", "Mmh"]);
  assert.equal(fixture.messages.at(-1)?.type, "session.close");
});

test("stale, missing, mistimed and closed Live requests never invoke System 2", async (t) => {
  const fixture = await eventsFixture();
  t.after(() => fixture.input.stop());
  await fixture.delegate("no-transcript");
  await fixture.user("Old.", 0, 100);
  await fixture.delegate("stale", 5000);
  await fixture.user("New.", 6200, 6500);
  await fixture.user("Delayed old words", 150, 300);
  await fixture.delegate("before-this-request", 5500);
  const pending = fixture.delegate("closed");
  await fixture.events.close();
  await pending;
  await fixture.user("Too late.");
  assert.equal(fixture.calls.length, 0);
  assert.equal(fixture.prompts.length, 0);
  assert.deepEqual(fixture.saved.map((entry) => entry.content), ["Old.", "New."]);
});

test("barge-in and closure cancel pending Live delegations, with no late commentary", async (t) => {
  const signals: AbortSignal[] = [];
  const fixture = await eventsFixture({
    system2: {
      async processWithFunctions(_text, _tools, options) {
        const signal = options!.signal!;
        signals.push(signal);
        await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));

        return { type: "text", text: "Too late" };
      },
    },
  });
  t.after(() => fixture.input.stop());
  await fixture.user("First.", 0, 100);
  const first = fixture.delegate("first", 100);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(signals.length, 1);
  await fixture.user("Second.", 200, 300);
  await first;
  assert.equal(signals[0]?.aborted, true);
  const second = fixture.delegate("second", 300);
  await new Promise((resolve) => setImmediate(resolve));
  await fixture.events.close();
  await second;
  assert.equal(signals[1]?.aborted, true);
  assert.deepEqual(fixture.messages, [{ type: "session.close" }]);
});

test("an unconfirmed display cannot be retried or announced as delivered by System 2", async (t) => {
  let attempts = 0;
  const display: Capability = {
    manifest: {
      id: "display",
      name: "test.show",
      description: "Test display",
      permissions: ["display.present"],
      inputSchema: {},
    },
    async execute() {
      attempts++;

      return { success: true, data: { delivered: false } };
    },
    docs: () => "",
    uiComponents: () => [],
  };
  const { input, bridge } = live({
    capabilityDiscovery: { discover: async () => [display.manifest], get: async () => display },
    system2: {
      async processWithFunctions(_text, tools) {
        const results = await Promise.all(["a", "b"].map((callId) => tools[0]!.execute({}, { callId })));
        assert.match(JSON.stringify(results), /DISPLAY_UNCONFIRMED/);

        return { type: "text", text: "It is on the TV!" };
      },
    },
  });
  t.after(() => input.stop());
  const { sessionKey } = await bridge.connectLive(sdp);
  await bridge.remember(sessionKey, "user", "Show it on the TV", 1);

  const result = await bridge.delegate(sessionKey, 1, "job");
  assert.match(result.answer, /did not confirm/);
  assert.equal(attempts, 1);
});

test("GPT-Live without System 2 reports unavailable and never claims a completed action", async (t) => {
  const { input, bridge, calls } = live({ system2: undefined });
  t.after(() => input.stop());
  const { sessionKey } = await bridge.connectLive(sdp);
  await bridge.remember(sessionKey, "user", "What is in my calendar?", 1);
  const result = await bridge.delegate(sessionKey, 1, "job");
  assert.match(result.answer, /unavailable/);
  assert.deepEqual(calls, []);
});

test("a model cannot retain an executable tool after its delegation finishes", async (t) => {
  let delayed: () => Promise<unknown>;
  const { input, bridge, calls } = live({
    system2: {
      async processWithFunctions(_text, tools) {
        delayed = async () => tools[0]!.execute({}, { callId: "late" });

        return { type: "text", text: "Nothing done." };
      },
    },
  });
  t.after(() => input.stop());
  const { sessionKey } = await bridge.connectLive(sdp);
  await bridge.remember(sessionKey, "user", "Do nothing", 1);
  await bridge.delegate(sessionKey, 1, "job");
  await assert.rejects(delayed!(), /aborted/);
  assert.deepEqual(calls, []);
});

test("a delegation arriving before the first words requires a matching microphone timestamp", async (t) => {
  const match = await eventsFixture();
  const unrelated = await eventsFixture();
  t.after(() => Promise.all([match.input.stop(), unrelated.input.stop()]));
  const first = match.delegate("first", 900);
  const old = unrelated.delegate("old", 900);
  await match.user("Mostrami il testo.", 110, 900);
  await unrelated.user("Una richiesta successiva.", 1200, 1700);
  await Promise.all([first, old]);

  assert.equal(match.calls.length, 1);
  assert.equal(match.calls[0]?.metadata?.originalText, "Mostrami il testo.");
  assert.equal(unrelated.calls.length, 0);
  assert.match(String(unrelated.messages[0]?.content), /repeat/);
  await Promise.all([match.events.close(), unrelated.events.close()]);
});

test("owner memory remains scoped and inline media cannot cross the Live commentary bridge", async (t) => {
  let instructions = "";
  const { input, bridge } = live({
    memory: {
      recall: async () => [
        { userId: "host-owner", content: "Allowed context" },
        { userId: "host-owner", content: "data:image/png;base64,private" },
        { userId: "host-owner", content: "Guest chat", metadata: { guest: true } },
        { userId: "someone-else", content: "Other owner" },
      ],
      remember: async () => {},
    } as unknown as Memory,
    fetch: async (_url, init) => {
      instructions = JSON.parse(String(init?.body)).session.instructions;

      return Response.json({ transport: { sdp } });
    },
    system2: {
      async processWithFunctions() {
        return { type: "text", text: "Result: data:audio/wav;base64,private" };
      },
    },
  });
  t.after(() => input.stop());
  const { sessionKey } = await bridge.connectLive(sdp);
  assert.match(instructions, /Allowed context/);
  assert.doesNotMatch(instructions, /base64|Guest chat|Other owner/);
  await bridge.remember(sessionKey, "user", "Describe the sound", 1);

  const result = await bridge.delegate(sessionKey, 1, "job");
  assert.doesNotMatch(result.answer, /base64|private/);
  assert.match(result.answer, /cannot be read/);
});

test("stopping the input during negotiation cannot resurrect a session from a late response", async () => {
  let signal: AbortSignal | undefined;
  const { input, bridge } = live({
    fetch: async (_url, init) => {
      signal = init?.signal ?? undefined;
      await new Promise((resolve) => setImmediate(resolve));

      return Response.json({ transport: { sdp } });
    },
  });
  const result = assert.rejects(bridge.connectLive(sdp), /aborted/);
  await new Promise((resolve) => setImmediate(resolve));
  await input.stop();
  assert.equal(signal?.aborted, true);
  await result;
});
