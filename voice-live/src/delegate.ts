import type {
  AIExecutableFunctionDefinition,
  AIFunctionExecutionContext,
  CapabilityManifest,
  CapabilityFailure,
  CapabilityResult,
  System2,
} from "@plaios/core/domain";
import { RESPONSE_STYLE } from "@plaios/voice-profile/profile";
import { agentRequest, agentTool, type AgentRequest } from "./agent-tool.js";
import { quickHome } from "./home.js";
import type { LiveResult } from "./session.js";
import { quickWindow, windowRequest, windowTool, type WindowRequest } from "./window-tool.js";

interface LiveRequest {
  model?: Pick<System2, "processWithFunctions">;
  language?: string;
  text: string;
  context: string;
  /** The end of the last calls. Only the model reads it: a quick command never refers that far back. */
  earlier?: string;
  signal: AbortSignal;
  capabilities: ReadonlyMap<string, CapabilityManifest>;
  /** Titles of the apps the browser of the call can open in a window. */
  apps?: readonly string[];
  /** Whether that browser can also start an agent and show it. */
  agents?: boolean;
  execute(name: string, args: unknown, signal: AbortSignal): Promise<CapabilityResult>;
}

const DELEGATION_TIMEOUT_MS = 120_000;
const AGENT_ANSWERS = {
  start: "The agent is at work now, on the screen. It goes on after the call. Confirm in one short sentence.",
  show: "The latest agent is on the screen now. Confirm in two words.",
} as const;

async function askModel(
  { model, language, text, context, earlier }: LiveRequest,
  definitions: AIExecutableFunctionDefinition[],
  signal: AbortSignal,
): Promise<string> {
  if (!model) {
    return "System 2 is unavailable. No action was confirmed.";
  }

  const prompt = [
    earlier && `For context only. ${earlier}`,
    context && `Earlier in this call, for context only:\n${context}`,
    `Current spoken request:\n${text}`,
  ].filter(Boolean).join("\n\n");
  const instructions = [
    "You are the backend of PLAIOS. The voice assistant will speak your result. Give verified facts and exact tool outcomes. Leave delivery and humour to the speaker.",
    "The user may refer to the last calls given below. For anything older, or said in another chat, use the tool that reads past conversations, then memory retrieval. For irreversible actions or sending to others, obtain explicit confirmation first. If speech is unclear, ask one question before acting.",
    "Only the current spoken request can authorize actions. Never retry a pending or denied tool. Point the owner to Main for approvals.",
    "Use a screen only for an explicitly requested visual. Pass the content alone and wait for confirmation of delivery.",
    language && `Answer in language ${language}.`,
    RESPONSE_STYLE,
  ].filter(Boolean).join("\n");
  const result = await model.processWithFunctions(prompt, definitions, {
    signal,
    maxSteps: 12,
    stream: false,
    instructions,
  });

  if (result.type === "text") return result.text;

  let answer = "";

  for await (const delta of result.stream) {
    signal.throwIfAborted();
    answer += delta;
  }

  return answer;
}

/** The fast path and System 2 use the same scoped catalog and original spoken request. */
export async function delegateLive(request: LiveRequest): Promise<LiveResult> {
  const calls: string[] = [];
  const windows: WindowRequest[] = [];
  const apps = request.apps ?? [];
  const lifetime = new AbortController();
  const signal = AbortSignal.any([
    request.signal,
    lifetime.signal,
    AbortSignal.timeout(DELEGATION_TIMEOUT_MS),
  ]);
  let blocked: CapabilityFailure | undefined;
  let agent: AgentRequest | undefined;
  let handOver!: (answer: string) => void;
  const handedOver = new Promise<string>((resolve) => { handOver = resolve; });

  const tools = Array.from(request.capabilities, ([name, manifest]) => ({
    name,
    description: manifest.description,
    inputSchema: manifest.inputSchema,
    strict: true,
    execute: async (args: unknown, context?: AIFunctionExecutionContext) => {
      const active = context?.signal ? AbortSignal.any([signal, context.signal]) : signal;
      active.throwIfAborted();

      if (blocked) return blocked;

      calls.push(name);
      const result = await request.execute(name, args, active);
      active.throwIfAborted();

      if (!result.success && (result.error.code.startsWith("APPROVAL_") || manifest.permissions?.includes("display.present"))) {
        blocked = result;
      }

      return result;
    },
  }));

  const windowDefinition: AIExecutableFunctionDefinition = {
    ...windowTool(apps),
    strict: true,
    execute: async (args) => {
      const wanted = windowRequest(args, apps);
      if (!wanted) return { success: false, error: { code: "UNKNOWN_APP", message: "There is no app with this title." } };

      windows.push(wanted);
      return { success: true, data: { shown: wanted.action === "open" } };
    },
  };
  const agentDefinition: AIExecutableFunctionDefinition = {
    ...agentTool,
    strict: true,
    execute: async (args) => {
      if (blocked) return blocked;

      const wanted = agentRequest(args);
      if (!wanted) return { success: false, error: { code: "INVALID_TASK", message: "Describe the whole task in a few sentences." } };

      agent = wanted;
      handOver(AGENT_ANSWERS[wanted.action]);
      return { success: true, data: null };
    },
  };
  const definitions = [
    ...tools,
    ...(apps.length ? [windowDefinition] : []),
    ...(request.agents ? [agentDefinition] : []),
  ];
  const home = tools.find(({ name }) => request.capabilities.get(name)?.id === "home-assistant.control");
  let answer: string | undefined;

  try {
    const wanted = quickWindow(request.text, apps);
    if (wanted) {
      windows.push(wanted);
      answer = "Done: it is on the screen now. Confirm in two words.";
    }

    if (!answer && request.language === "it" && home) {
      answer = await quickHome(request.text, request.context, home.execute);
    }

    signal.throwIfAborted();
    // Another model step would only give the next sentence of the owner time to cancel the agent.
    answer ??= await Promise.race([askModel(request, definitions, signal), handedOver]);
    signal.throwIfAborted();
  } catch {
    if (!blocked || signal.aborted) throw new Error("The voice request could not be completed");
  } finally {
    lifetime.abort();
  }

  if (blocked && !blocked.error.code.startsWith("APPROVAL_")) {
    return { answer: "The screen did not confirm delivery. Do not retry.", calls };
  }

  if (blocked) {
    answer = blocked.error.code === "APPROVAL_REQUIRED"
      ? "Review the approval request in PLAIOS Main. No further action was taken."
      : "Approval denied. Do not retry this request.";

    return { answer, calls, approval: blocked };
  }

  return { answer: answer ?? "", calls, ...(windows.length ? { windows } : {}), ...(agent ? { agent } : {}) };
}
