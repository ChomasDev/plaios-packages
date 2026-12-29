import type { VoiceBridge } from "./session.js";
import { record, type VoiceOutput } from "./voice-events.js";

interface Turn {
  role: "user" | "assistant";
  number: number;
  text: string;
  start?: number;
  end?: number;
  updated: number;
  timer?: ReturnType<typeof setTimeout>;
  saved?: Promise<boolean>;
  delegation?: string;
}

const LATE_WORDS_MS = 350;
const SPEAKER_GAP_MS = 800;
const QUIET_MS = 2_200;
const MAX_REQUEST_AGE_MS = 4_000;
const NO_REQUEST = "No new request was clear. Ask the speaker to repeat it. No action was taken.";

function timestamp(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

/** Each speaker has an independent transcript. Overlapping acknowledgements can occur mid-word. */
export class LiveEvents {
  private readonly latest: Partial<Record<Turn["role"], Turn>> = {};
  private readonly seen = new Set<string>();
  private pending?: Turn;
  private sequence = 0;
  private closed = false;

  constructor(
    private readonly bridge: Pick<VoiceBridge, "delegate" | "remember" | "cancel">,
    private readonly key: string,
    private readonly ui: VoiceOutput,
  ) {}

  async handle(event: unknown): Promise<void> {
    if (this.closed || !record(event)) return;

    switch (event.type) {
      case "session.input_transcript.delta":
        return this.append("user", event);
      case "session.output_transcript.delta":
        return this.append("assistant", event);
      case "session.delegation.created": {
        const id = record(event.delegation) && event.delegation.id;
        if (typeof id !== "string" || !id.trim() || id.length > 256 || this.seen.has(id)) return;

        this.seen.add(id);
        const offset = timestamp(event.offset_ms);
        if (event.offset_ms !== undefined && offset === undefined) return this.comment(id, NO_REQUEST);

        return this.delegate(id, offset);
      }
    }
  }

  async close() {
    if (this.closed) return;

    this.closed = true;
    this.interrupt();
    this.ui.send({ type: "session.close" });
    await Promise.all(Object.values(this.latest).map((turn) => this.flush(turn)));
  }

  private interrupt() {
    const turn = this.pending;
    if (!turn) return;

    this.pending = undefined;
    void this.bridge.cancel(this.key, turn.number).catch(() => {
      if (!this.closed) this.ui.error("Non so se la richiesta di prima si è fermata.");
    });
  }

  private append(role: Turn["role"], event: Record<string, unknown>) {
    if (typeof event.delta !== "string" || !event.delta) return;

    const start = timestamp(event.start_ms);
    const end = timestamp(event.end_ms);
    let turn = this.latest[role];

    if ((event.start_ms !== undefined && start === undefined) || (event.end_ms !== undefined && end === undefined)) return;

    if (start !== undefined && end !== undefined && end < start) return;

    if (turn?.end !== undefined && end !== undefined && (end < turn.end || (turn.saved && end === turn.end))) return;

    const gap = start !== undefined && turn?.end !== undefined ? start - turn.end : 0;
    const other = this.latest[role === "user" ? "assistant" : "user"];

    if (turn && (turn.saved || gap > QUIET_MS || (gap > SPEAKER_GAP_MS && other && other.updated >= turn.updated))) {
      void this.flush(turn);
      turn = undefined;
    }

    if (!turn) {
      if (!event.delta.trim()) return;

      if (role === "user") {
        this.interrupt();
        this.sequence++;
      }

      turn = {
        role,
        number: Math.max(1, this.sequence),
        text: "",
        start,
        updated: Date.now(),
      };
      this.latest[role] = turn;
    }

    turn.text += event.delta;
    turn.end = end ?? turn.end;
    turn.updated = Date.now();
    this.ui.hear?.({ role, text: turn.text.trim() });
    clearTimeout(turn.timer);
    turn.timer = setTimeout(() => this.flush(turn), QUIET_MS);
  }

  private flush(turn: Turn): Promise<boolean> {
    if (turn.saved) return turn.saved;

    clearTimeout(turn.timer);
    const text = turn.text.trim();
    this.ui.push({ role: turn.role, text });
    turn.saved = this.bridge.remember(this.key, turn.role, text, turn.number).then(
      () => true,
      () => {
        if (!this.closed) this.ui.error("Non riesco a salvare quello che hai detto. Comincia una nuova chiamata.");

        return false;
      },
    );

    return turn.saved;
  }

  private comment(id: string, content: string) {
    if (!this.closed) this.ui.send({ type: "session.commentary.append", delegation_id: id, content });
  }

  private async delegate(id: string, offset?: number) {
    // The first fragment can trail the request. Require a matching timestamp in this case.
    const waitingForSpeech = !this.latest.user && offset !== undefined;
    if (waitingForSpeech) await new Promise((resolve) => setTimeout(resolve, LATE_WORDS_MS));

    const turn = this.latest.user;
    if (!turn || turn.delegation || (waitingForSpeech && turn.start === undefined) ||
        (offset !== undefined && turn.start !== undefined && offset < turn.start)) {
      return this.comment(id, NO_REQUEST);
    }

    // Bind before waiting so a second delegation or a new utterance cannot claim this request.
    turn.delegation = id;

    if (!waitingForSpeech && !turn.saved && (offset === undefined || (turn.end ?? 0) < offset || !/[\s.!?]$/.test(turn.text))) {
      await new Promise((resolve) => setTimeout(resolve, LATE_WORDS_MS));
    }

    if (this.closed || this.latest.user !== turn) return;

    const lag = offset !== undefined && turn.end !== undefined ? offset - turn.end : 0;
    if (Math.max(lag, Date.now() - turn.updated) > MAX_REQUEST_AGE_MS || !/[\p{L}\p{N}]/u.test(turn.text)) {
      return this.comment(id, NO_REQUEST);
    }

    const saved = await this.flush(turn);
    if (this.closed || this.latest.user !== turn) return;

    if (!saved) return this.comment(id, NO_REQUEST);

    this.pending = turn;

    try {
      const result = await this.bridge.delegate(this.key, turn.number, id);
      if (this.closed || this.pending !== turn) return;

      for (const text of result.calls) this.ui.push({ role: "tool", text });

      for (const request of result.windows ?? []) this.ui.window?.(request);

      const isDone = !result.agent || this.ui.agent?.(result.agent);
      if (!isDone) return this.comment(id, "There is no agent to show, and none was started. Offer to start one.");

      if (result.approval) this.ui.push({ role: "tool", text: result.answer });

      this.comment(id, result.answer || "No result was confirmed. Tell the user.");
    } catch {
      if (this.pending === turn) this.comment(id, "The backend failed. Tell the user that nothing was confirmed.");
    } finally {
      if (this.pending === turn) this.pending = undefined;
    }
  }
}
