import assert from "node:assert/strict";
import test from "node:test";
import type { CapabilityCatalog, CapabilityManifest, System2 } from "@plaios/core/domain";
import { AGENT_TOOL, agentRequest, type AgentRequest } from "../src/agent-tool.js";
import { VoiceLiveInput, type RealtimeTool } from "../src/index.js";
import { LiveEvents } from "../src/live-events.js";
import { VoiceEvents, type VoiceOutput } from "../src/voice-events.js";

const sdp = "v=0\r\n";
const task = "Raccogli i fatti confermati su Aurora e salvali.";
const subagents = {
  id: "plaios.subagents",
  name: "subagents",
  version: "1.0.0",
  description: "Sub-agents of a request",
  inputSchema: { type: "object" },
} as unknown as CapabilityManifest;
const catalog: CapabilityCatalog = { discover: async () => [subagents], get: async () => undefined };
const silent: VoiceOutput = { push() {}, send() {}, error: (message) => assert.fail(message) };

type Ask = System2["processWithFunctions"];

async function call(t: { after(fn: () => unknown): void }, ask: Ask, agent: (request: AgentRequest) => boolean) {
  const input = new VoiceLiveInput({
    model: "gpt-live-1.2",
    apiKey: "test",
    ownerId: "owner",
    capabilityDiscovery: catalog,
    fetch: async () => Response.json({ transport: { sdp } }),
    system2: { processWithFunctions: ask },
  });
  t.after(() => input.stop());

  const bridge = input.microfrontendData();
  const { sessionKey } = await bridge.connectLive(sdp, null, [], true);
  const said: string[] = [];
  const events = new LiveEvents(bridge, sessionKey, {
    ...silent,
    agent,
    send: ({ content }) => { if (typeof content === "string") said.push(content); },
  });
  const say = async (text: string, at: number, id: string) => {
    await events.handle({ type: "session.input_transcript.delta", delta: text, start_ms: at, end_ms: at + 900 });
    await events.handle({ type: "session.delegation.created", delegation: { id }, offset_ms: at + 900 });
  };

  return { events, say, said };
}

test("an agent started by voice reaches the page at once, without waiting for the model to finish", async (t) => {
  const started: AgentRequest[] = [];
  let isStopped = false;
  const { events, say, said } = await call(t, async (_text, tools, options) => {
    assert.deepEqual(tools.map(({ name }) => name), [AGENT_TOOL]);
    await tools[0]!.execute({ action: "start", task }, { callId: "one", ...options });

    // The model would go on talking: the request must not wait for it.
    return new Promise((_resolve, reject) => options!.signal!.addEventListener("abort", () => {
      isStopped = true;
      reject(new Error("aborted"));
    }));
  }, (request) => { started.push(request); return true; });

  await say("Lancia un agente che raccolga i fatti su Aurora.", 0, "one");
  assert.deepEqual(started, [{ action: "start", task }]);
  assert.match(said[0]!, /at work now/);
  assert.equal(isStopped, true);
  await events.close();
});

test("a request to see an agent is honest when there is none", async (t) => {
  const { events, say, said } = await call(t, async (_text, tools, options) => {
    await tools[0]!.execute({ action: "show", task: "" }, { callId: "one", ...options });
    return { type: "text", text: "" };
  }, () => false);

  await say("Fammi vedere l’agente.", 0, "one");
  assert.match(said[0]!, /no agent to show/);
  await events.close();
});

test("the next request knows that the one before was cut off", async (t) => {
  const prompts: string[] = [];
  const { events, say } = await call(t, async (text, _tools, options) => {
    prompts.push(String(text));
    if (prompts.length > 1) return { type: "text", text: "Ecco." };

    return new Promise((_resolve, reject) => options!.signal!.addEventListener("abort", () => reject(new Error("aborted"))));
  }, () => true);

  const first = say("Lancia un agente su Aurora.", 0, "one");
  while (!prompts.length) await new Promise((resolve) => setTimeout(resolve, 5));
  await say("Riesci ad aprirlo?", 9_000, "two");
  await first;

  assert.match(prompts[1]!, /Aurora[^]*interrupted before it finished[^]*Riesci ad aprirlo/);
  assert.doesNotMatch(prompts[0]!, /interrupted/);
  await events.close();
});

test("Realtime offers the agent tool only to a page that has agents, in place of the sub-agents of the host", async (t) => {
  let tools: RealtimeTool[] = [];
  const input = new VoiceLiveInput({
    apiKey: "test",
    ownerId: "owner",
    capabilityDiscovery: catalog,
    fetch: (async (_url: unknown, init: RequestInit) => {
      tools = JSON.parse(String(init.body)).session.tools;
      return Response.json({ value: "ek_test" });
    }) as typeof fetch,
  });
  t.after(() => input.stop());
  const bridge = input.microfrontendData();

  await bridge.createSession();
  assert.deepEqual(tools.map(({ name }) => name), ["subagents"]);

  const { sessionKey } = await bridge.createSession(null, [], true);
  assert.deepEqual(tools.map(({ name }) => name), [AGENT_TOOL]);

  const started: AgentRequest[] = [];
  const events = new VoiceEvents({ ...bridge, callTool: () => assert.fail("the host has no page") }, sessionKey, {
    ...silent,
    agent: (request) => { started.push(request); return true; },
  });
  await events.handle({ type: "input_audio_buffer.committed", item_id: "one" });
  await events.handle({ type: "response.created", response: { id: "one" } });
  await events.handle({ type: "conversation.item.input_audio_transcription.completed", item_id: "one", transcript: "Lancia un agente" });
  await events.handle({
    type: "response.done",
    response: { id: "one", status: "completed", output: [{ type: "function_call", name: AGENT_TOOL, call_id: "one", arguments: JSON.stringify({ action: "start", task }) }] },
  });
  assert.deepEqual(started, [{ action: "start", task }]);
});

test("a task must say something and stay short", () => {
  assert.deepEqual(agentRequest({ action: "show", task: "" }), { action: "show" });

  for (const value of [undefined, {}, { action: "start", task: " " }, { action: "start", task: "a".repeat(4_001) }, { action: "stop", task }]) {
    assert.equal(agentRequest(value), undefined);
  }
});
