import type { CapabilityExecutionContext, CapabilityManifest, CapabilityResult } from "@plaios/core/domain";
import type { TelegramTurn } from "./outbox.js";

export const progressManifest: CapabilityManifest = {
  id: "telegram.progress",
  name: "send_telegram_update",
  version: "1.0.0",
  description: "For long multi-step work in the current Telegram conversation, send one short, silent, user-facing progress update with a concrete finding before continuing. Use when asked for updates (aggiornamenti, tienimi aggiornato) or when a result would help now. Skip routine tasks. The final reply is delivered separately.",
  inputSchema: {
    type: "object",
    properties: { text: { type: "string", description: "One plain-text update, up to 500 characters, in the user's language." } },
    required: ["text"],
    additionalProperties: false,
  },
  permissions: ["network.outbound"],
  tags: ["telegram", "progress"],
};

export const progressDocs = `Send an interim result during a long Telegram task when the user benefits from hearing it now. Only the active sender and conversation can receive it. There is no recipient parameter. Use at most once per turn and continue working. Do not send a generic acknowledgement, hidden reasoning, raw tool logs or secrets. Do not repeat the progress message in the final answer. For multiple paragraphs of an ordinary response just use blank lines in the final answer.`;

export async function sendProgress(
  input: { text: string },
  context: CapabilityExecutionContext,
  turn: TelegramTurn | undefined,
  send: (text: string, turn: TelegramTurn) => Promise<void>,
): Promise<CapabilityResult> {
  const fail = (message: string): CapabilityResult => ({
    success: false,
    error: { code: "TELEGRAM_UPDATE_UNAVAILABLE", message, retryable: false },
  });
  if (!turn?.active || !turn.userId || turn.userId !== context.userId ||
      turn.sessionId !== context.sessionId || turn.inputId !== context.metadata?.inputMessageId ||
      context.metadata.channel !== "telegram" || context.metadata.guest || context.signal?.aborted) {
    return fail("Updates require the active owner's Telegram turn.");
  }
  if (turn.answered || turn.progressSent) return fail("Finish with a normal reply. No further updates are allowed.");
  const text = typeof input?.text === "string" ? input.text.trim() : "";
  if (!text || [...text].length > 500) return fail("Use a short update of 1–500 characters.");
  turn.progressSent = true;
  try {
    await send(text, turn);
    return { success: true, data: { sent: true } };
  } catch {
    return fail("Could not confirm the update. Continue with the final reply.");
  }
}
