import assert from "node:assert/strict";
import test from "node:test";
import { ClaudeCodeProvider } from "../dist/src/index.js";

const definition = {
  name: "lookup",
  description: "Test",
  inputSchema: { type: "object", properties: {} },
  execute: async () => ({ success: true, data: "private tool output" }),
};
const call = { type: "function-call", name: "lookup", arguments: {}, text: null, finishOnSuccess: false };
const answer = { type: "text", name: "", arguments: null, text: "ok", finishOnSuccess: false };
const usage = {
  input_tokens: 8,
  cache_read_input_tokens: 2,
  cache_creation_input_tokens: 4,
  output_tokens: 3,
};
const expected = {
  model: "actual-model",
  calls: 1,
  inputTokens: 14,
  outputTokens: 3,
  estimated: false,
};

function result(fields = {}) {
  return { type: "result", subtype: "success", result: "ok", num_turns: 1, ...fields };
}

function delta(text) {
  return {
    type: "stream_event",
    parent_tool_use_id: null,
    event: { type: "content_block_delta", delta: { type: "text_delta", text } },
  };
}

function provider(...turns) {
  const instance = new ClaudeCodeProvider({ model: "alias", apiKey: "sk-private" });
  instance.open = () => ({
    async *turn() {
      const current = turns.shift();
      assert.ok(current, "unexpected model turn");
      yield* current;
    },
    close() {},
  });

  return instance;
}

test("plain text streaming uses the final SDK totals once and the resolved model id", async () => {
  const reports = [];
  const model = provider([
    {
      type: "assistant",
      parent_tool_use_id: null,
      message: { model: "actual-model", usage: { input_tokens: 9999 } },
    },
    delta("o"),
    delta("k"),
    result({ usage, num_turns: 2 }),
  ]);

  const response = await model.processInput("private", {
    stream: true,
    onUsage: (item) => reports.push(item),
  });

  assert.deepEqual(reports, []);
  assert.deepEqual(await Array.fromAsync(response.stream), ["o", "k"]);
  assert.deepEqual(reports, [{ ...expected, calls: 2 }]);
});

test("differencing cumulative modelUsage counts each step and cache token once", async () => {
  const reports = [];
  const first = {
    inputTokens: 8,
    cacheReadInputTokens: 2,
    cacheCreationInputTokens: 4,
    outputTokens: 3,
    thinkingTokens: 2,
    cacheCreationEphemeral5mInputTokens: 4,
    extra: "private",
  };
  const second = { ...first, inputTokens: 13, cacheReadInputTokens: 6, outputTokens: 9 };
  const model = provider(
    [result({ usage, structured_output: call, modelUsage: { "actual-model": first } })],
    [result({ usage, structured_output: answer, modelUsage: { "actual-model": second } })],
  );

  const response = await model.processWithFunctions("private", [definition], {
    onUsage: (item) => reports.push(item),
  });

  assert.deepEqual(response, { type: "text", text: "ok" });
  assert.deepEqual(reports, [expected, { ...expected, inputTokens: 9, outputTokens: 6 }]);
});

test("a gap in cumulative counters never charges earlier tool steps twice", async () => {
  const reports = [];
  const model = provider(
    [result({ structured_output: call })],
    [result({
      usage,
      structured_output: answer,
      modelUsage: { alias: { inputTokens: 100, outputTokens: 100 } },
    })],
  );

  const response = await model.processWithFunctions("private", [definition], {
    stream: true,
    onUsage: (item) => reports.push(item),
  });

  assert.deepEqual(await Array.fromAsync(response.stream), ["ok"]);
  assert.equal(reports.length, 2);
  assert.equal(reports[0].estimated, true);
  assert.equal(reports[0].outputTokens, Math.ceil(JSON.stringify(call).length / 4));
  assert.deepEqual(reports[1], { ...expected, model: "alias" });
});

test("a turn costs what the cumulative SDK price grew by", async () => {
  const reports = [];
  const spent = (inputTokens, cacheReadInputTokens, costUSD) => ({ alias: { inputTokens, cacheReadInputTokens, outputTokens: 10, costUSD } });
  const model = provider(
    [result({ structured_output: call, modelUsage: spent(100, 900, 0.5) })],
    [result({ structured_output: answer, modelUsage: spent(150, 1900, 0.75) })],
  );

  await model.processWithFunctions("private", [definition], { onUsage: (item) => reports.push(item) });

  assert.deepEqual(reports.map(({ inputTokens, costUsd }) => ({ inputTokens, costUsd })), [
    { inputTokens: 1000, costUsd: 0.5 },
    { inputTokens: 1050, costUsd: 0.25 },
  ]);
});

test("early tool success, plain responses and function calls estimate from text when usage is absent", async () => {
  const reports = [];
  const options = { onUsage: (item) => reports.push(item) };
  const model = provider(
    [result({ structured_output: { ...call, finishOnSuccess: true, text: "done" } })],
    [result({ result: "hello" })],
    [result({ structured_output: { key: "private" } })],
  );

  await model.processWithFunctions("private", [definition], options);
  await model.processInput("private", options);
  await model.functionCall("private", definition, options);
  assert.equal(reports.length, 3);
  assert.ok(reports.every((item) => item.estimated && item.calls === 1 && item.inputTokens === 2));
  assert.equal(reports[1].outputTokens, 2);
  assert.doesNotMatch(JSON.stringify(reports), /private/);
});

test("a failed SDK result is reported once and still throws", async () => {
  const reports = [];
  const model = provider([result({ subtype: "error_during_execution", is_error: true, usage })]);

  await assert.rejects(
    model.processInput("private", { onUsage: (item) => reports.push(item) }),
    /Claude Code failed/,
  );
  assert.deepEqual(reports, [{ ...expected, model: "alias" }]);
});

test("cancelling a partial stream estimates only observed output", async () => {
  const reports = [];
  const model = provider([delta("hello"), delta(" world"), result({ usage })]);
  const response = await model.processInput("private", {
    stream: true,
    onUsage: (item) => reports.push(item),
  });

  for await (const chunk of response.stream) {
    assert.equal(chunk, "hello");
    break;
  }

  assert.equal(reports.length, 1);
  assert.equal(reports[0].estimated, true);
  assert.equal(reports[0].outputTokens, 2);
});

test("multiple models share the turn count and never expose other SDK fields", async () => {
  const reports = [];
  const model = provider([
    {
      type: "assistant",
      parent_tool_use_id: null,
      message: { model: "main" },
    },
    result({
      num_turns: 2,
      modelUsage: {
        main: { inputTokens: 21, outputTokens: 4 },
        helper: { inputTokens: 12, outputTokens: 3, private: "sk-private" },
      },
    }),
  ]);

  await model.processInput("private", { onUsage: (item) => reports.push(item) });
  assert.deepEqual(reports, [
    { model: "helper", calls: 0, inputTokens: 12, outputTokens: 3, estimated: false },
    { model: "main", calls: 2, inputTokens: 21, outputTokens: 4, estimated: false },
  ]);
});

test("incomplete SDK counters retain the observed side and estimate the missing side", async () => {
  const reports = [];
  const model = provider([result({ usage: { input_tokens: 17 } })]);

  await model.processInput("private", { onUsage: (item) => reports.push(item) });
  assert.deepEqual(reports, [
    { model: "alias", calls: 1, inputTokens: 17, outputTokens: 1, estimated: true },
  ]);
});
