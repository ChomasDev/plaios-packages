import assert from "node:assert/strict";
import test from "node:test";
import { CodexProvider } from "../dist/src/index.js";

const definition = {
  name: "lookup",
  description: "Test",
  inputSchema: { type: "object", properties: {} },
  execute: async () => ({ success: true, data: "private tool output" }),
};
const usage = {
  input_tokens: 19,
  cached_input_tokens: 11,
  output_tokens: 9,
  reasoning_output_tokens: 2,
  extra: "private",
};
const expected = {
  model: "test-model",
  calls: 1,
  inputTokens: 19,
  outputTokens: 9,
  estimated: false,
};

function provider(thread, model = "test-model") {
  const instance = new CodexProvider({ model, apiKey: "sk-private" });
  instance.codex = { startThread: () => thread };

  return instance;
}

function streamed(...turns) {
  return provider({
    async runStreamed() {
      const current = turns.shift();
      assert.ok(current, "unexpected turn");
      async function* events() {
        const { text, usage } = current;
        yield { type: "item.updated", item: { type: "agent_message", text: text.slice(0, 3) } };
        yield { type: "item.completed", item: { type: "agent_message", text } };

        if (usage) {
          yield { type: "turn.completed", usage };
          yield { type: "turn.completed", usage };
        }
      }

      return { events: events() };
    },
  });
}

test("plain input and structured function calls report SDK totals without adding subsets", async () => {
  const reports = [];
  const options = { onUsage: (item) => reports.push(item) };
  const model = provider({ run: async () => ({ finalResponse: "{}", usage }) });

  await model.processInput("private", options);
  await model.functionCall("private", definition, options);
  assert.deepEqual(reports, [expected, expected]);
});

test("one SDK usage snapshot per streamed turn, including repeated completion events", async () => {
  const reports = [];
  const response = await streamed({ text: "hello", usage }).processInput("private", {
    stream: true,
    onUsage: (item) => reports.push(item),
  });

  assert.deepEqual(reports, []);
  assert.deepEqual(await Array.fromAsync(response.stream), ["hel", "lo"]);
  assert.deepEqual(reports, [expected]);
});

test("a tool turn and its follow-up are independently metered, with fallback only for missing usage", async () => {
  const reports = [];
  const call = { type: "function-call", name: "lookup", arguments: {}, text: null, finishOnSuccess: false };
  const answer = { type: "text", name: "", arguments: null, text: "ok", finishOnSuccess: false };
  const model = streamed({ text: JSON.stringify(call), usage }, { text: JSON.stringify(answer) });

  assert.deepEqual(
    await model.processWithFunctions("private", [definition], { onUsage: (item) => reports.push(item) }),
    { type: "text", text: "ok" },
  );
  assert.equal(reports.length, 2);
  assert.deepEqual(reports[0], expected);
  assert.deepEqual(reports[1], {
    model: "test-model",
    calls: 1,
    inputTokens: reports[1].inputTokens,
    outputTokens: Math.ceil(JSON.stringify(answer).length / 4),
    estimated: true,
  });
  assert.ok(reports[1].inputTokens > 0);
});

test("early tool success counts only the requesting step even without runStreamed", async () => {
  const reports = [];
  const call = { type: "function-call", name: "lookup", arguments: {}, text: "done", finishOnSuccess: true };
  const model = provider({ run: async () => ({ finalResponse: JSON.stringify(call), usage }) });

  const result = await model.processWithFunctions("private", [definition], {
    stream: true,
    onUsage: (item) => reports.push(item),
  });

  assert.deepEqual(await Array.fromAsync(result.stream), ["done"]);
  assert.deepEqual(reports, [expected]);
});

test("missing counters are estimated from lengths without exporting secrets or paths", async () => {
  const reports = [];
  const model = provider({ run: async () => ({ finalResponse: "hello", usage: null }) }, "sk-private");

  await model.processInput({ text: "private", images: [{ path: "/tmp/private.png" }] }, {
    onUsage: (item) => reports.push(item),
  });

  assert.equal(reports.length, 1);
  assert.equal(reports[0].model, "unknown");
  assert.equal(reports[0].outputTokens, 2);
  assert.equal(reports[0].estimated, true);
  assert.doesNotMatch(JSON.stringify(reports), /private/);
});

test("closing a stream before SDK completion produces one partial estimate", async () => {
  const reports = [];
  const response = await streamed({ text: "hello", usage }).processInput("private", {
    stream: true,
    onUsage: (item) => reports.push(item),
  });

  for await (const chunk of response.stream) {
    assert.equal(chunk, "hel");
    break;
  }

  assert.equal(reports.length, 1);
  assert.equal(reports[0].estimated, true);
  assert.equal(reports[0].outputTokens, 1);
});
