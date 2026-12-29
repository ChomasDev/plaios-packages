import type { CapabilityResult } from "@plaios/core/domain";
import { AGENT_TOOL, agentRequest, type AgentRequest } from "./agent-tool.js";
import type { VoiceBridge } from "./session.js";
import { WINDOW_TOOL, type WindowRequest } from "./window-tool.js";

export interface VoiceLine {
  role: "user" | "assistant" | "tool";
  text: string;
}

export interface VoiceOutput {
  push(line: VoiceLine): void;
  /** Words of a line that is not finished yet. `push` replaces them with the whole line. */
  hear?(line: VoiceLine): void;
  /** Opens or closes an app on the page. False when it cannot. */
  window?(request: WindowRequest): boolean;
  /** Starts an agent on the page or shows the latest one. False when it cannot. */
  agent?(request: AgentRequest): boolean;
  send(event: Record<string, unknown>): void;
  error(message: string): void;
}

interface Turn {
  id: string;
  number: number;
  transcribed: boolean;
  responses: Set<string>;
  ready: Promise<boolean>;
  finish(ready: boolean): void;
}

const TRANSCRIPT_TIMEOUT_MS = 5_000;
const MAX_TOOL_OUTPUT = 20_000;

export function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function output(result: CapabilityResult): string {
  const serialized = JSON.stringify(result);
  if (serialized.length <= MAX_TOOL_OUTPUT) return serialized;

  return JSON.stringify({
    success: false,
    error: { code: "VOICE_RESULT_TOO_LARGE", message: "The result is too large to read out." },
  });
}

// Realtime can finish a response before transcription, or send an older transcript after barge-in.
export class VoiceEvents {
  private current?: Turn;
  private sequence = 0;
  private closed = false;

  constructor(
    private readonly bridge: VoiceBridge,
    private readonly key: string,
    private readonly ui: VoiceOutput,
  ) {}

  close() {
    this.closed = true;
    this.current?.finish(false);
    this.current = undefined;
  }

  async handle(event: unknown): Promise<void> {
    if (this.closed || !record(event)) return;

    const turn = this.current;
    const text = typeof event.transcript === "string" ? event.transcript.trim() : "";

    switch (event.type) {
      case "input_audio_buffer.speech_started":
        this.interrupt();
        return;

      case "input_audio_buffer.committed":
        if (typeof event.item_id !== "string" || !event.item_id || turn?.id === event.item_id) return;

        this.interrupt();
        this.current = this.newTurn(event.item_id);
        return;

      case "conversation.item.input_audio_transcription.failed":
        if (turn && turn.id === event.item_id && !turn.transcribed) {
          turn.transcribed = true;
          turn.finish(false);
        }
        return;

      case "conversation.item.input_audio_transcription.completed":
        if (!turn || turn.id !== event.item_id || turn.transcribed) return;

        turn.transcribed = true;
        if (!text) return turn.finish(false);

        this.ui.push({ role: "user", text });

        try {
          await this.bridge.remember(this.key, "user", text, turn.number);
          turn.finish(true);
        } catch {
          turn.finish(false);
          if (this.current === turn) this.ui.error("Non riesco a salvare quello che hai detto. Comincia una nuova chiamata.");
        }
        return;

      case "response.created":
        if (turn && record(event.response) && typeof event.response.id === "string") {
          turn.responses.add(event.response.id);
        }
        return;

      case "response.output_audio_transcript.done":
        if (!text || !turn || !turn.responses.has(String(event.response_id))) return;

        this.ui.push({ role: "assistant", text });
        await this.bridge.remember(this.key, "assistant", text, turn.number);
        return;

      case "response.done":
        if (!turn || !record(event.response) || !turn.responses.delete(String(event.response.id))) return;

        // A cancelled response can also emit function_call_arguments.done. Only execute final calls.
        if (event.response.status === "completed" && Array.isArray(event.response.output)) {
          await this.tools(turn, event.response.output);
        }
        return;

      case "error":
        this.ui.error(record(event.error) ? String(event.error.message ?? "Il servizio vocale ha segnalato un errore.") : "Il servizio vocale ha segnalato un errore.");
    }
  }

  private interrupt() {
    const turn = this.current;
    if (!turn) return;

    this.current = undefined;
    turn.finish(false);
    void this.bridge.cancel(this.key, turn.number).catch(() => {
      if (!this.closed) this.ui.error("Non so se la richiesta di prima si è fermata.");
    });
  }

  private newTurn(id: string): Turn {
    let finish!: (ok: boolean) => void;
    const ready = new Promise<boolean>((resolve) => { finish = resolve; });

    return {
      id,
      number: ++this.sequence,
      transcribed: false,
      responses: new Set(),
      ready,
      finish,
    };
  }

  private async tools(turn: Turn, items: unknown[]) {
    const calls = items.filter(record).filter((item) => item.type === "function_call");
    if (!calls.length) return;

    const timeout = setTimeout(() => turn.finish(false), TRANSCRIPT_TIMEOUT_MS);
    const ready = await turn.ready;
    clearTimeout(timeout);

    for (const call of calls) {
      if (turn !== this.current) return;

      if (typeof call.name !== "string" || typeof call.call_id !== "string") continue;

      const result = ready
        ? await this.execute(turn, call.name, call.arguments)
        : { success: false as const, error: {
            code: "VOICE_TRANSCRIPT_REQUIRED",
            message: "Please ask the user to repeat their request.",
          } };

      if (turn !== this.current) return;

      this.ui.send({
        type: "conversation.item.create",
        item: { type: "function_call_output", call_id: call.call_id, output: output(result) },
      });
    }

    this.ui.send({ type: "response.create" });
  }

  private async execute(turn: Turn, name: string, raw: unknown): Promise<CapabilityResult> {
    try {
      const args: unknown = JSON.parse(String(raw));

      if (name === WINDOW_TOOL) {
        return this.ui.window?.(args as WindowRequest)
          ? { success: true, data: null }
          : { success: false, error: { code: "UNKNOWN_APP", message: "This app cannot be opened here." } };
      }

      if (name === AGENT_TOOL) {
        const request = agentRequest(args);

        return request && this.ui.agent?.(request)
          ? { success: true, data: null }
          : { success: false, error: { code: "NO_AGENT", message: "No agent was started or shown." } };
      }

      this.ui.push({ role: "tool", text: name });
      const result = await this.bridge.callTool(this.key, turn.number, name, args);

      if (!result.success && this.current === turn) {
        const message = result.error.code === "APPROVAL_REQUIRED"
          ? "Review the approval request in PLAIOS."
          : result.error.code === "APPROVAL_DENIED" ? "Approval denied." : result.error.message;
        this.ui.push({ role: "tool", text: message });
      }

      return result;
    } catch {
      return {
        success: false,
        error: { code: "VOICE_TOOL_FAILED", message: "The voice tool could not complete its request." },
      };
    }
  }
}
