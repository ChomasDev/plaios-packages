import type {
  AIExecutableFunctionDefinition,
  AIFunctionProcessOptions,
  AIInput,
  AIProcessResult,
  AIProvider,
  ModelUsage,
} from "@plaios/core/domain";

function modelId(value: string): string | undefined {
  if (typeof value !== "string" || !/^[\w@][\w.:/@+-]{0,159}$/.test(value)) return;

  if (/(?:^|[/:])(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-|AKIA|AIza)|:\/\//i.test(value)) return;

  return value;
}

function count(value: number | undefined): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/** Older providers may finish without reporting usage, including at the end of a lazy stream. */
export async function processWithUsage(
  model: AIProvider,
  input: AIInput,
  functions: readonly AIExecutableFunctionDefinition[],
  options: AIFunctionProcessOptions,
): Promise<AIProcessResult> {
  const invoke = (settings: AIFunctionProcessOptions) => functions.length
    ? model.processWithFunctions(input, functions, settings)
    : model.processInput(input, settings);

  const { onUsage } = options;
  if (!onUsage) return invoke(options);

  let reported = false;
  const selectedModel = modelId(model.model) ?? "unknown";

  const report = (usage: ModelUsage): void => {
    if (!count(usage.calls)) return;

    reported = true;
    const { inputTokens, outputTokens, costUsd } = usage;

    onUsage({
      model: modelId(usage.model) ?? selectedModel,
      calls: usage.calls,
      estimated: usage.estimated !== false || !count(inputTokens) || !count(outputTokens),
      ...(count(inputTokens) ? { inputTokens } : {}),
      ...(count(outputTokens) ? { outputTokens } : {}),
      ...(typeof costUsd === "number" && costUsd >= 0 ? { costUsd } : {}),
    });
  };

  function estimate(outputLength: number): void {
    if (reported) return;

    const text = typeof input === "string" ? input : input.text;
    report({
      model: selectedModel,
      inputTokens: Math.ceil((text.length + (options.instructions?.length ?? 0)) / 4),
      outputTokens: Math.ceil(outputLength / 4),
      estimated: true,
      calls: 1,
    });
  }

  async function* measured(stream: AsyncIterable<string>): AsyncGenerator<string> {
    let outputLength = 0;

    try {
      for await (const chunk of stream) {
        outputLength += chunk.length;
        yield chunk;
      }
    } finally {
      estimate(outputLength);
    }
  }

  try {
    const result = await invoke({ ...options, onUsage: report });
    if (result.type === "stream") return { type: "stream", stream: measured(result.stream) };

    estimate(result.text.length);

    return result;
  } catch (error) {
    estimate(0);
    throw error;
  }
}
