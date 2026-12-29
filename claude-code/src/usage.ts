import type { SDKMessage, SDKResultMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import type { AIProcessOptions, ModelUsage } from "@plaios/core";

type UserContent = SDKUserMessage["message"]["content"];
type Counts = { inputTokens: number; outputTokens: number; costUsd?: number };

function count(value: number | undefined): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function price(value: number | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function modelId(value: string): string {
  if (typeof value !== "string" || !/^[\w@][\w.:/@+-]{0,159}$/.test(value)) return "unknown";

  if (/(?:^|[/:])(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-|AKIA|AIza)|:\/\//i.test(value)) return "unknown";

  return value;
}

function inputWithCache(input: number | undefined, read = 0, created = 0): number | undefined {
  if (!count(input) || !count(read) || !count(created)) return;

  const total = input + read + created;

  return count(total) ? total : undefined;
}

function totals(result?: SDKResultMessage): Map<string, Counts> | undefined {
  const models = new Map<string, Counts>();

  for (const [model, usage] of Object.entries(result?.modelUsage ?? {})) {
    const inputTokens = inputWithCache(
      usage?.inputTokens,
      usage?.cacheReadInputTokens,
      usage?.cacheCreationInputTokens,
    );

    if (inputTokens === undefined || !count(usage?.outputTokens)) return;

    // Cached input is most of a turn and costs a fraction of the list price: only the SDK can price it.
    const costUsd = price(usage.costUSD) ? usage.costUSD : undefined;
    models.set(model, { inputTokens, outputTokens: usage.outputTokens, costUsd });
  }

  return models.size ? models : undefined;
}

function inputLength(content: UserContent): number {
  if (typeof content === "string") return content.length;

  return content.reduce((length, part) => length + (part.type === "text" ? part.text.length : 0), 0);
}

function outputLength(result: SDKResultMessage | undefined, streamed: number): number {
  if (result?.subtype !== "success") return streamed;

  if (result.structured_output !== undefined) return JSON.stringify(result.structured_output).length;

  return result.result?.length ?? streamed;
}

/** Counters in modelUsage are cumulative within one query. usage and num_turns are per turn. */
export function trackTurns(
  session: { turn(content: UserContent): AsyncIterable<SDKMessage> },
  configuredModel: string,
  onUsage: AIProcessOptions["onUsage"],
) {
  let previous: Map<string, Counts> | undefined = new Map();

  return async function* turn(content: UserContent): AsyncGenerator<SDKMessage> {
    let model = configuredModel;
    let streamed = 0;
    let result: SDKResultMessage | undefined;

    try {
      for await (const message of session.turn(content)) {
        if (message.type === "assistant" && message.parent_tool_use_id === null) {
          model = message.message.model;
        }

        if (message.type === "stream_event" && message.parent_tool_use_id === null) {
          const event = message.event;
          if (event.type === "message_start") model = event.message.model;

          if (event.type === "content_block_delta") {
            if (event.delta.type === "text_delta") streamed += event.delta.text.length;

            if (event.delta.type === "input_json_delta") streamed += event.delta.partial_json.length;
          }
        }

        if (message.type === "result") {
          result = message;
          if (message.subtype !== "success" || message.is_error) {
            throw new Error(`Claude Code failed (${message.subtype}${message.subtype === "success" ? `: ${message.result}` : ""})`);
          }
        }

        yield message;
      }
    } finally {
      if (onUsage) {
        const current = totals(result);
        const reports = usageForTurn(model, content, streamed, result, previous, current);
        previous = current;

        for (const report of reports) onUsage(report);
      }
    }
  };
}

function usageForTurn(
  model: string,
  content: UserContent,
  streamed: number,
  result: SDKResultMessage | undefined,
  previous: Map<string, Counts> | undefined,
  current: Map<string, Counts> | undefined,
): ModelUsage[] {
  const calls = count(result?.num_turns) && result.num_turns > 0 ? result.num_turns : 1;
  const reports: ModelUsage[] = [];

  if (previous && current) {
    for (const [id, total] of current) {
      const prior = previous.get(id);
      const inputTokens = total.inputTokens - (prior?.inputTokens ?? 0);
      const outputTokens = total.outputTokens - (prior?.outputTokens ?? 0);
      if (inputTokens < 0 || outputTokens < 0 || (prior && !inputTokens && !outputTokens)) continue;

      const costUsd = prior ? Number(total.costUsd) - Number(prior.costUsd) : total.costUsd;

      reports.push({
        model: modelId(id),
        inputTokens,
        outputTokens,
        ...(price(costUsd) ? { costUsd } : {}),
        estimated: false,
        calls: 0,
      });
    }
  }

  if (reports.length) {
    // Additional models can contribute tokens without duplicating this turn's round-trips.
    const main = reports.find((report) => report.model === model) ?? reports[0]!;
    main.calls = calls;

    // The host keeps the last reported ID as the primary model for this turn.
    return [...reports.filter((report) => report !== main), main];
  }

  const usage = result?.usage;
  const inputTokens = inputWithCache(
    usage?.input_tokens,
    usage?.cache_read_input_tokens,
    usage?.cache_creation_input_tokens,
  );
  const outputTokens = usage?.output_tokens;
  const resolvedModel = current?.size === 1 ? current.keys().next().value : model;

  return [{
    model: modelId(resolvedModel ?? model),
    calls,
    estimated: inputTokens === undefined || !count(outputTokens),
    inputTokens: inputTokens ?? Math.ceil(inputLength(content) / 4),
    outputTokens: count(outputTokens) ? outputTokens : Math.ceil(outputLength(result, streamed) / 4),
  }];
}
