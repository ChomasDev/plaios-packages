import type { Environment, System1, SystemAnswers, SystemAskOptions, SystemQuestions } from "@plaios/core/domain";
import { TypeSafeClient, type Fetch } from "@typesafe-ai/sdk";

export interface JevSystem1Options {
  env?: Pick<Environment, "get">;
  apiKey?: string;
  /** Jev model; omitted uses TYPESAFE_DEFAULT_MODEL, then jev-latest. */
  model?: string;
  fetch?: Fetch;
}

/** System 1 backed by TypeSafe Jev. */
export class JevSystem1 implements System1 {
  readonly model: string;
  private readonly apiKey: string | undefined;
  private readonly fetch: Fetch | undefined;
  private client: TypeSafeClient | undefined;

  constructor(options: JevSystem1Options = {}) {
    this.apiKey = options.apiKey ?? options.env?.get("JEV_API_KEY") ?? options.env?.get("TYPESAFE_API_KEY");
    this.model = options.model || options.env?.get("TYPESAFE_DEFAULT_MODEL") || "jev-latest";
    this.fetch = options.fetch;
  }

  async ask(state: Record<string, unknown>, questions: SystemQuestions, options: SystemAskOptions = {}): Promise<SystemAnswers> {
    // Keep an absent configured key from silently selecting process credentials inside the SDK.
    if (!this.apiKey?.trim()) throw new Error("Missing Jev System 1 API key");

    this.client ??= new TypeSafeClient({
      apiKey: this.apiKey,
      ...(this.fetch ? { fetch: this.fetch } : {}),
    });
    const { answers, model, usage } = await this.client.systemOne(
      { state: state as never, questions: questions as never, model: this.model },
      { signal: options.signal },
    );
    const inputTokens = tokens(usage?.input_tokens);
    const outputTokens = tokens(usage?.output_tokens);
    options.onUsage?.({
      model: model || this.model,
      calls: 1,
      inputTokens,
      outputTokens,
      estimated: inputTokens === undefined || outputTokens === undefined,
    });

    return answers as SystemAnswers;
  }
}

function tokens(value: number | undefined): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}
