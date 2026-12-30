import assert from "node:assert/strict";
import test from "node:test";
import type {
  AgentLoopOptions,
  AIProvider,
  Capability,
  CapabilityExecutionContext,
  CapabilityFailure,
  CapabilityManifest,
  InputMessage,
  ModelUsage,
} from "@plaios/core/domain";
import { DefaultAgentLoop } from "../src/index.js";

const message: InputMessage = {
  id: "input-1",
  channel: "telegram",
  sessionId: "session-1",
  userId: "owner",
  text: "private input",
  createdAt: new Date(),
};

const direct: AgentLoopOptions = { capabilityIds: ["tool"], stream: false, bypassModel: true };

async function collect(stream: AsyncIterable<string>): Promise<string[]> {
  const chunks: string[] = [];
  for await (const chunk of stream) chunks.push(chunk);

  return chunks;
}

function provider(model: string, methods: Partial<AIProvider> = {}): AIProvider {
  return {
    provider: "stub",
    model,
    settings: {},
    async processInput() { throw new Error("unexpected model call"); },
    async processWithFunctions() { throw new Error("unexpected tool loop"); },
    async functionCall() { throw new Error("unexpected function call"); },
    ...methods,
  };
}

function loop(
  model: AIProvider,
  economyModel?: AIProvider,
  execute?: Capability["execute"],
  execution?: CapabilityManifest["execution"],
): DefaultAgentLoop {
  return new DefaultAgentLoop({
    model,
    economyModel,
    instructions: "test",
    alwaysCapabilityIds: [],
    capabilityDiscovery: {
      async discover() { return []; },
      async get(id) {
        if (id !== "tool" || !execute) return;

        return {
          manifest: {
            id,
            name: id,
            description: "",
            inputSchema: { type: "object" },
            execution,
          },
          docs: () => "",
          uiComponents: () => [],
          execute,
        };
      },
    },
  });
}

test("economy is selected only when requested and configured, with no failover on failure", async () => {
  const calls: string[] = [];
  const usage: ModelUsage[] = [];
  const standard = provider("standard", {
    async processInput() {
      calls.push("standard");
      return { type: "text", text: "ok" };
    },
  });
  const economy = provider("economy", {
    async processInput() {
      calls.push("economy");
      throw new Error("model failed");
    },
  });
  const options: AgentLoopOptions = {
    capabilityIds: [],
    stream: false,
    onUsage: (item) => usage.push(item),
  };

  await loop(standard, economy).run(message, options);
  await loop(standard).run(message, { ...options, modelTier: "economy" });

  await assert.rejects(
    loop(standard, economy).run(message, { ...options, modelTier: "economy" }),
    /model failed/,
  );

  assert.deepEqual(calls, ["standard", "standard", "economy"]);
  assert.deepEqual(usage.map((item) => item.model), calls);
  assert.ok(usage.every((item) => item.estimated && item.calls === 1));
  assert.equal(usage[0]?.outputTokens, 1);
});

test("a lazy tool stream forwards only usage fields, once for each provider step", async () => {
  const usage: ModelUsage[] = [];
  const step = { model: "actual-model", calls: 1, inputTokens: 7, outputTokens: 4, estimated: false };
  const economy = provider("alias", {
    async processWithFunctions(_input, functions, options) {
      async function* stream() {
        const reported = { ...step, prompt: "private input", apiKey: "secret" };
        options?.onUsage?.(reported);
        await functions[0]!.execute({}, { callId: "call" });
        yield "Hello";
        yield "!";
        options?.onUsage?.(step);
      }

      return { type: "stream", stream: stream() };
    },
  });
  const agent = loop(provider("standard"), economy, async () => ({ success: true, data: "ok" }));

  const response = await agent.run(message, {
    capabilityIds: ["tool"],
    modelTier: "economy",
    stream: true,
    onUsage: (item) => usage.push(item),
  });

  assert.equal(usage.length, 0);
  assert.equal(response.type, "stream");
  assert.deepEqual(await collect(response.stream), ["Hello", "!"]);
  assert.deepEqual(usage, [step, step]);
});

test("an unmetered stream counts chunks together and a direct image report uses economy", async () => {
  const usage: ModelUsage[] = [];
  const economy = provider("economy", {
    async processInput(input) {
      assert.equal(typeof input, "object");
      async function* stream() {
        yield "a";
        yield "bcd";
      }

      return { type: "stream", stream: stream() };
    },
  });
  const agent = loop(provider("standard"), economy, async () => ({
    success: true,
    data: { localPath: "/tmp/image.png", summary: "ok" },
  }));

  const response = await agent.run({ ...message, text: "descrivi" }, {
    ...direct,
    stream: true,
    modelTier: "economy",
    onUsage: (item) => usage.push(item),
  });

  assert.equal(response.type, "stream");
  assert.equal(usage.length, 0);
  assert.deepEqual(await collect(response.stream), ["a", "bcd"]);
  assert.equal(usage.length, 1);
  assert.equal(usage[0]?.model, "economy");
  assert.equal(usage[0]?.estimated, true);
  assert.equal(usage[0]?.outputTokens, 1);
});

test("only trusted message metadata reaches direct, normal and guest calls", async () => {
  const contexts: CapabilityExecutionContext[] = [];
  const trusted = {
    originalText: "original",
    device: "phone",
    deviceId: "id-1",
    room: "office",
    messageThreadId: 0,
    replyToMessageId: 123,
  };
  const attachments: InputMessage["attachments"] = [
    { type: "image", path: "/tmp/photo.jpg", mediaType: "image/jpeg" },
  ];
  const input = {
    ...message,
    attachments,
    metadata: {
      ...trusted,
      channel: "spoofed",
      inputMessageId: "spoofed",
      guest: true,
      attachments: [],
      bypassModel: true,
      apiKey: "secret",
    },
  };
  const model = provider("normal", {
    async processWithFunctions(_input, definitions) {
      await definitions[0]!.execute(
        { device: "spoofed", room: "other", metadata: { guest: false, originalText: "spoofed" } },
        { callId: "model" },
      );

      return { type: "text", text: "ok" };
    },
  });
  const agent = loop(model, undefined, async (_input, context) => {
    contexts.push(context);
    return { success: true, data: "ok" };
  });
  const expected = {
    ...trusted,
    inputMessageId: input.id,
    channel: input.channel,
    guest: false,
  };

  await agent.run(input, { ...direct, onUsage: () => assert.fail("direct calls need no model") });
  await agent.run(input, { ...direct, bypassModel: false });
  await agent.run({ ...input, guest: { instructions: "public only" } }, direct);

  assert.deepEqual(contexts.map((context) => context.metadata), [
    { ...expected, bypassModel: true },
    expected,
    { ...expected, guest: true },
  ]);
});

for (const code of ["APPROVAL_REQUIRED", "APPROVAL_PENDING", "APPROVAL_DENIED", "TIMEOUT", "THROWN"]) {
  test(`${code} prevents direct fallback and a second model-directed execution`, async () => {
    let calls = 0;
    let modelCalls = 0;
    const model = provider("normal", {
      async processWithFunctions(_input, definitions) {
        modelCalls++;
        const tool = definitions[0]!;

        try {
          await tool.execute({ action: "send" }, { callId: "first" });
        } catch (error) {
          assert.equal(code, "THROWN");
          assert.match(String(error), /failed/);
        }

        const repeated = await tool.execute(
          { action: "send", text: "different" },
          { callId: "repeat" },
        ) as CapabilityFailure;
        assert.equal(repeated.success, false);
        assert.equal(repeated.error.retryable, false);

        return { type: "text", text: "finished" };
      },
    });
    const agent = loop(model, undefined, async () => {
      calls++;
      if (code === "THROWN") throw new Error("failed");

      return { success: false, error: { code, message: "failed", retryable: true } };
    }, { idempotent: code.startsWith("APPROVAL") });

    assert.deepEqual(await agent.run(message, direct), { type: "text", text: "failed" });
    assert.equal(modelCalls, 0);
    assert.equal(calls, 1);

    await agent.run(message, { ...direct, bypassModel: false });
    assert.equal(calls, 2);
    assert.equal(modelCalls, 1);
  });
}

test("an explicit command miss allows a single model fallback and idempotent reads may retry", async () => {
  let calls = 0;
  let modelCalls = 0;
  const economy = provider("economy", {
    async processWithFunctions(_input, definitions) {
      modelCalls++;
      const tool = definitions[0]!;
      await tool.execute({ action: "read" }, { callId: "read-1" });
      await tool.execute({ action: "read" }, { callId: "read-2" });

      return { type: "text", text: "ok" };
    },
  });
  const agent = loop(provider("standard"), economy, async () => {
    calls++;
    const code = calls === 1 ? "NOT_A_HOME_COMMAND" : "READ_FAILED";

    return { success: false, error: { code, message: "failed" } };
  }, { idempotentActions: ["read"] });

  await agent.run(message, { ...direct, modelTier: "economy" });
  assert.equal(calls, 3);
  assert.equal(modelCalls, 1);
});

test("an economy stream failure preserves measured usage and never starts the standard model", async () => {
  const usage: ModelUsage[] = [];
  const step = { model: "actual", calls: 1, inputTokens: 11, outputTokens: 2, estimated: false };
  let standardCalls = 0;
  const standard = provider("standard", {
    async processInput() {
      standardCalls++;
      return { type: "text", text: "unexpected" };
    },
  });
  const economy = provider("alias", {
    async processInput(_input, options) {
      async function* stream() {
        yield "partial";
        options?.onUsage?.(step);
        throw new Error("stream failed");
      }

      return { type: "stream", stream: stream() };
    },
  });

  const result = await loop(standard, economy).run(message, {
    capabilityIds: [],
    stream: true,
    modelTier: "economy",
    onUsage: (item) => usage.push(item),
  });

  assert.equal(result.type, "stream");
  await assert.rejects(collect(result.stream), /stream failed/);
  assert.deepEqual(usage, [step]);
  assert.equal(standardCalls, 0);
});

test("an approval about one exact call leaves the rest of the tool usable", async () => {
  const waiting = { success: false, error: { code: "APPROVAL_REQUIRED", message: "waiting", details: { onlyThisCall: true } } } as const;
  const results: unknown[] = [];
  const model = provider("normal", {
    async processWithFunctions(_input, [tool]) {
      for (const command of ["rm", "ls", "rm"]) {
        results.push(await tool!.execute({ command }, { callId: command }));
      }

      return { type: "text", text: "finished" };
    },
  });
  const agent = loop(model, undefined, async (input) =>
    (input as { command: string }).command === "ls" ? { success: true, data: "files" } : waiting);

  await agent.run(message, { ...direct, bypassModel: false });
  assert.deepEqual(results, [waiting, { success: true, data: "files" }, waiting]);
});

test("the tools always offered can come from a configuration", async () => {
  const asked: string[] = [];
  const agent = (alwaysCapabilityIds?: string) => new DefaultAgentLoop({
    model: provider("normal", { async processInput() { return { type: "text", text: "ok" }; } }),
    alwaysCapabilityIds,
    capabilityDiscovery: {
      async discover() { return []; },
      async get(id) { asked.push(id); return undefined; },
    },
  });

  await agent(" cli.run-command, memory.retrieval ").run(message, { capabilityIds: ["tool"], stream: false });
  assert.deepEqual(asked.splice(0), ["cli.run-command", "memory.retrieval", "tool"]);

  await agent(" , ").run(message, { capabilityIds: [], stream: false });
  assert.deepEqual(asked, ["memory.retrieval", "agent-os.docs"]);
});
