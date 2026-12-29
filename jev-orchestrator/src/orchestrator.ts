import type {
  AIFunctionDefinition,
  CapabilityCatalog,
  CapabilityManifest,
  InputMessage,
  Memory,
  MemoryProposal,
  OrchestrationDecision,
  Orchestrator,
  OrchestratorOptions,
  OutputTarget,
  System1,
  System2,
  SystemAnswers,
  SystemQuestion,
  SystemQuestions,
} from "@plaios/core/domain";
import {
  choice,
  findMatchingProtocol,
  noul,
  noulOf,
  parseProtocolRemember,
  protocolConfirmation,
  protocolUserId,
  saveProtocol,
  type ProtocolMemory,
} from "@plaios/systems";
import {
  briefSummary,
  candidateLimit,
  localTimeReply,
  sameChannelTurn,
  shortlist,
  simpleRead,
  singleReadCapability,
} from "./routing.js";

export interface JevOrhcestatorOrchestratorOptions {
  capabilityDiscovery: CapabilityCatalog;
  system1?: System1;
  system2?: System2;
  memory?: Memory;
  maxCapabilities?: number;
  routingCandidateLimit?: number;
  timeZone?: string;
}

const CAPABILITY_THRESHOLD = 0.5;
const DIRECT_THRESHOLD = 0.7;
const MEMORY_THRESHOLD = 0.6;
const MEMORY_PROPOSAL_LIMIT = 8;

interface ProposedMemory {
  content?: unknown;
  kind?: unknown;
  factDate?: unknown;
  people?: unknown;
  reason?: unknown;
}

const MEMORY_PROPOSALS: AIFunctionDefinition<{ memories?: ProposedMemory[] }> = {
  name: "propose_memories",
  description: "Durable facts from the user's latest message, to store in long-term memory.",
  strict: true,
  inputSchema: {
    type: "object",
    properties: {
      memories: {
        type: "array",
        maxItems: MEMORY_PROPOSAL_LIMIT,
        items: {
          type: "object",
          properties: {
            content: { type: "string", description: "One complete, standalone fact in the user's language, with full names instead of pronouns or nicknames." },
            kind: { type: "string", enum: ["semantic", "episodic"], description: "episodic for something that happened, semantic for a lasting fact or preference." },
            factDate: { type: ["string", "null"], description: "ISO-8601 date the fact happened or became true, resolved from words like 'ieri', or null." },
            people: { type: "array", items: { type: "string" }, description: "Canonical names of the people involved." },
            reason: { type: "string" },
          },
          required: ["content", "kind", "factDate", "people", "reason"],
          additionalProperties: false,
        },
      },
    },
    required: ["memories"],
    additionalProperties: false,
  },
};

export class JevOrhcestatorOrchestrator implements Orchestrator {
  private readonly capabilityDiscovery: CapabilityCatalog;
  private readonly memory: ProtocolMemory | undefined;
  private readonly maxCapabilities: number;
  private readonly routingCandidateLimit: number;
  private readonly timeZone: string;
  private readonly system1: System1 | undefined;
  private readonly system2: System2 | undefined;

  constructor(options: JevOrhcestatorOrchestratorOptions) {
    if (!options.capabilityDiscovery) {
      throw new Error("JevOrhcestatorOrchestrator requires capability discovery");
    }

    this.capabilityDiscovery = options.capabilityDiscovery;
    this.memory = options.memory;
    this.maxCapabilities = Math.max(0, options.maxCapabilities ?? 50);
    this.routingCandidateLimit = candidateLimit(options.routingCandidateLimit);
    this.timeZone = new Intl.DateTimeFormat("it-IT", {
      timeZone: options.timeZone ?? "Europe/Rome",
    }).resolvedOptions().timeZone;
    this.system1 = options.system1;
    this.system2 = options.system2;
  }

  async orchestrate(
    message: InputMessage,
    outputs: readonly OutputTarget[],
    options: OrchestratorOptions = {},
  ): Promise<OrchestrationDecision> {
    const { signal } = options;

    signal?.throwIfAborted();

    const preferred = outputs.find((output) => output.channel === message.metadata?.preferredOutputChannel);
    const channel = outputs.find((output) => output.channel === message.channel);
    const proactive = message.metadata?.proactive === true && preferred;
    const fallback = proactive || channel || preferred || outputs[0];

    if (!fallback) {
      throw new Error("JevOrhcestatorOrchestrator requires at least one output");
    }

    const remembered = await this.rememberProtocol(message, fallback.channel);

    if (remembered) return remembered;

    await this.expandProtocol(message);
    signal?.throwIfAborted();

    const text = currentUserText(message);
    const sameChannel = sameChannelTurn(message, fallback.channel, text);
    const local = sameChannel && rawText(message) === text && !message.metadata?.protocolTrigger;
    const simple = local && simpleRead(text) && !needsGenerativeModel(text);
    const directText = simple && localTimeReply(text, this.timeZone);

    if (directText) {
      return {
        capabilityIds: [],
        outputChannel: fallback.channel,
        additionalOutputs: [],
        directText,
        reason: "Exact local time or date request.",
      };
    }

    const catalog = this.maxCapabilities > 0 ? await this.capabilityDiscovery.discover() : [];

    signal?.throwIfAborted();

    if (simple) {
      const readId = await singleReadCapability(this.capabilityDiscovery, catalog, text);

      signal?.throwIfAborted();

      if (readId) {
        return {
          capabilityIds: [readId],
          outputChannel: fallback.channel,
          additionalOutputs: [],
          bypassModel: true,
          reason: `Single read recognized by ${readId}.`,
        };
      }
    }

    const history = conversationHistory(message);
    const previous = history.slice().reverse().find((turn) => turn.role === "user");
    const { candidates, remaining } = await shortlist(
      this.capabilityDiscovery,
      catalog,
      text,
      previous?.content,
      this.routingCandidateLimit,
    );
    const protocolHint = protocolRoutingHint(message);

    signal?.throwIfAborted();

    function delivery(choice?: string) {
      const selected = outputs.find((output) => output.channel === choice) ?? fallback;
      const outputChannel = proactive
        ? proactive.channel
        : preferRequestedOutput(text, outputs, selected.channel);

      return {
        outputChannel,
        additionalOutputs: outputChannel === fallback.channel
          ? []
          : [{
              outputChannel: fallback.channel,
              content: "text" as const,
              text: acknowledgement(outputChannel),
            }],
      };
    }

    try {
      const { answers, system } = await this.ask(
        {
          text,
          history,
          channel: message.channel,
          capabilities: candidates.map(({ id, name, description }) => ({ id, name, description })),
          outputs: outputs.map(({ channel, description }) => ({
            channel,
            description: description ?? `Send the response to ${channel}`,
          })),
        },
        routingQuestions(candidates, remaining, outputs, history, protocolHint),
        signal,
      );

      signal?.throwIfAborted();

      const destination = delivery(answers.output?.choice);
      const { outputChannel } = destination;
      const ranked = candidates
        .map((capability) => ({
          capability,
          noul: noulOf(answers, capabilityQuestionId(capability.id)),
        }))
        .filter((item) => item.noul >= CAPABILITY_THRESHOLD)
        .sort((left, right) => right.noul - left.noul)
        .slice(0, this.maxCapabilities);

      const other = answers.otherCapability;
      const recovered = other?.type === "choice"
        && other.choice !== "none"
        && remaining.find(({ id }) => id === other.choice);
      const direct = ranked.find(({ capability, noul }) =>
        noul >= DIRECT_THRESHOLD
        && capability.tags?.includes("direct")
        && !capability.execution?.requiresApproval,
      );
      const multiStep = needsGenerativeModel(text) || noulOf(answers, "multiStep") >= DIRECT_THRESHOLD;
      const bypassModel = Boolean(direct)
        && sameChannel
        && outputChannel === message.channel
        && !multiStep
        && !recovered;
      const capabilityIds = bypassModel
        ? [direct!.capability.id]
        : ranked.map((item) => item.capability.id);

      if (recovered && capabilityIds.length < this.maxCapabilities) {
        capabilityIds.push(recovered.id);
      }

      const deferMemoryProposal = noulOf(answers, "memory") >= MEMORY_THRESHOLD;
      const economy = local
        && outputChannel === message.channel
        && !multiStep
        && !deferMemoryProposal
        && !capabilityIds.length
        && briefSummary(text);

      const decided = system === 2 ? "System 2" : "System 1";

      return {
        capabilityIds,
        ...destination,
        deferMemoryProposal,
        bypassModel,
        ...(economy ? { modelTier: "economy" } : {}),
        reason: bypassModel
          ? `${decided} sent the message directly to ${capabilityIds[0]}.`
          : multiStep
            ? `Multi-step request sent to the generative model with ${capabilityIds.join(", ") || "no capabilities"} → ${outputChannel}.`
            : `${decided} selected ${capabilityIds.join(", ") || "no capabilities"} → ${outputChannel}.`,
      };
    } catch {
      signal?.throwIfAborted();

      return {
        capabilityIds: candidates.slice(0, this.maxCapabilities).map(({ id }) => id),
        ...delivery(),
        bypassModel: false,
        reason: "System 1/2 routing failed. Using the local candidate list.",
      };
    }
  }

  /**
   * Runs after the response (deferMemoryProposal) and turns the facts the user told into
   * memories: people, dated events, projects, preferences. Nothing is cut: a long story
   * becomes several complete memories, and memory-graph chunks any that stay long.
   */
  async proposeMemory(
    message: InputMessage,
    options: OrchestratorOptions = {},
  ): Promise<readonly MemoryProposal[]> {
    if (typeof this.system2?.functionCall !== "function") return [];
    const text = currentUserText(message).trim();
    if (!text) return [];
    const call = await this.system2.functionCall(
      memoryProposalPrompt(text, conversationHistory(message), message.createdAt),
      MEMORY_PROPOSALS,
      { signal: options.signal },
    );
    const memories = Array.isArray(call.arguments?.memories) ? call.arguments.memories : [];
    return memories.slice(0, MEMORY_PROPOSAL_LIMIT).flatMap(toMemoryProposal);
  }

  // System 1 is optional: without it, or when it fails, System 2 answers.
  private async ask(
    state: Record<string, unknown>,
    questions: SystemQuestions,
    signal?: AbortSignal,
  ): Promise<{ answers: SystemAnswers; system: 1 | 2 }> {
    if (this.system1) {
      try {
        return { answers: await this.system1.ask(state, questions, { signal }), system: 1 };
      } catch (error) {
        if (!this.system2 || signal?.aborted) throw error;
      }
    }
    if (!this.system2) throw new Error("No System 1 or System 2 is configured");
    return { answers: await this.system2.ask(state, questions, { signal }), system: 2 };
  }

  private async rememberProtocol(
    message: InputMessage,
    outputChannel: string,
  ): Promise<OrchestrationDecision | undefined> {
    const remembered = parseProtocolRemember(currentUserText(message));
    if (!remembered) return undefined;

    const userId = protocolUserId(message);
    if (!await saveProtocol(this.memory, userId, remembered)) {
      return {
        capabilityIds: [],
        outputChannel,
        directText: userId
          ? "Non ho salvato il protocollo perché la memoria non è disponibile."
          : "Non posso salvare il protocollo senza sapere a quale profilo associarlo.",
      };
    }

    message.metadata = {
      ...message.metadata,
      protocolRemembered: true,
      protocolTrigger: remembered.trigger,
      protocolConfirmation: protocolConfirmation(remembered),
    };

    return {
      capabilityIds: [],
      outputChannel,
      additionalOutputs: [],
      bypassModel: true,
      reason: "Saved the user's protocol in procedural memory.",
    };
  }

  private async expandProtocol(message: InputMessage): Promise<void> {
    if (typeof message.metadata?.protocolTrigger === "string") return;

    const matched = await findMatchingProtocol(this.memory, protocolUserId(message), currentUserText(message));
    if (!matched) return;

    message.metadata = {
      ...message.metadata,
      originalText: matched.expansion,
      protocolTrigger: matched.trigger,
    };
  }
}

function routingQuestions(
  capabilities: readonly CapabilityManifest[],
  remaining: readonly CapabilityManifest[],
  outputs: readonly OutputTarget[],
  history: Array<{ role: string; content: string }> = [],
  protocolHint = "",
) {
  const historyHint = history.length > 0
    ? " Resolve pronouns and follow-ups such as 'le metti blu' using the recent conversation in `history`."
    : "";
  const extraHint = `${historyHint}${protocolHint}`;
  const questions: Record<string, SystemQuestion> = {
    memory: noul(
      "Does `text` state a durable fact, preference, relationship, or ongoing goal that should be remembered later?",
    ),
    multiStep: noul(
      "Does `text` require more than one step, such as doing something and then inspecting, describing, or sending the result? Simple single commands like turning on a light or locking a Mac are not multi-step.",
    ),
  };

  if (outputs.length > 1) {
    questions.output = choice(
      "Which output channel should receive the response? Prefer `channel` unless the user asks to send it somewhere else.",
      Object.fromEntries(
        outputs.map((output) => [
          output.channel,
          output.description ?? `Send the response to ${output.channel}`,
        ]),
      ),
    );
  }

  if (remaining.length) {
    questions.otherCapability = choice(
      `Which other tool is needed beyond the detailed candidates? Choose none if unsure.${extraHint}`,
      {
        ...Object.fromEntries(remaining.map(({ id, name }) => [id, name])),
        none: "No other tool",
      },
    );
  }

  for (const { id } of capabilities) {
    questions[capabilityQuestionId(id)] = noul(
      `Would capability \`${id}\` in the state materially help answer \`text\`?${extraHint}`,
    );
  }

  return questions;
}

function memoryProposalPrompt(
  text: string,
  history: Array<{ role: string; content: string }>,
  createdAt: Date | undefined,
): string {
  const recent = history.slice(-6).map((turn) => `${turn.role.toUpperCase()}: ${turn.content}`).join("\n");
  return [
    `Today is ${new Date(createdAt ?? Date.now()).toISOString().slice(0, 10)}.`,
    "Extract the durable facts the user states in LATEST: people and how they relate to the user, dated events, projects, plans, preferences.",
    "Skip greetings, questions, commands to devices, and anything only true for the next few minutes. Return an empty list when there is nothing to keep.",
    "Write every fact completely, in the user's language. Never shorten or cut a story: split a long story into several memories, one per scene, each one complete.",
    "Use the conversation only to resolve pronouns and nicknames (\"lei\", \"la Vale\") to full names.",
    ...(recent ? [`CONVERSATION:\n${recent}`] : []),
    `LATEST:\n${text}`,
  ].join("\n\n");
}

// entities is read by the host's memory policy to link the people to the new memory.
type RememberProposal = Extract<MemoryProposal, { operation: "remember" }> & {
  entities?: Array<{ type: string; name: string }>;
};

function toMemoryProposal(memory: ProposedMemory): RememberProposal[] {
  const content = typeof memory?.content === "string" ? memory.content.trim() : "";
  if (!content) return [];
  const factDate =
    typeof memory.factDate === "string" && !Number.isNaN(Date.parse(memory.factDate))
      ? new Date(memory.factDate)
      : undefined;
  const people = Array.isArray(memory.people)
    ? memory.people.filter((name): name is string => typeof name === "string" && name.trim() !== "")
    : [];
  return [
    {
      operation: "remember",
      kind: memory.kind === "semantic" ? "semantic" : "episodic",
      content,
      reason: typeof memory.reason === "string" ? memory.reason : "Fact stated by the user in chat.",
      confidence: 0.8,
      ...(factDate ? { factDate } : {}),
      ...(people.length > 0 ? { entities: people.map((name) => ({ type: "people", name: name.trim() })) } : {}),
    },
  ];
}

function capabilityQuestionId(id: string): string {
  return `cap:${id}`;
}

const HISTORY_LIMIT = 10;

function rawText(message: InputMessage): string {
  return typeof message.metadata?.originalText === "string" ? message.metadata.originalText : message.text;
}

function currentUserText(message: InputMessage): string {
  const raw = rawText(message);
  const turns = parseTranscriptTurns(raw);
  return turns[lastUserIndex(turns)]?.content ?? raw;
}

function conversationHistory(
  message: InputMessage,
): Array<{ role: string; content: string }> {
  const value = message.metadata?.conversationHistory;
  const raw = rawText(message);
  if (!Array.isArray(value)) return previousTranscriptTurns(raw).slice(-HISTORY_LIMIT);
  const turns = value.flatMap((entry) => {
    if (!entry || typeof entry !== "object") return [];
    const role = "role" in entry && typeof entry.role === "string" ? entry.role : "";
    const content = "content" in entry && typeof entry.content === "string" ? entry.content : "";
    return role && content ? [{ role, content }] : [];
  });
  return (turns.length > 0 ? turns : previousTranscriptTurns(raw)).slice(-HISTORY_LIMIT);
}

function parseTranscriptTurns(text: string): Array<{ role: string; content: string }> {
  const trimmed = text.trim();
  if (!/(?:^|\n)(?:USER|ASSISTANT|SYSTEM):/i.test(trimmed)) return [];
  return trimmed
    .split(/\n(?=(?:USER|ASSISTANT|SYSTEM):)/i)
    .flatMap((block) => {
      const match = block.match(/^(USER|ASSISTANT|SYSTEM):\s*([\s\S]*)$/i);
      if (!match) return [];
      const content = match[2]!.trim();
      if (!content) return [];
      return [{ role: match[1]!.toLowerCase(), content }];
    });
}

function previousTranscriptTurns(text: string): Array<{ role: string; content: string }> {
  const turns = parseTranscriptTurns(text);
  const index = lastUserIndex(turns);
  return index > 0 ? turns.slice(0, index) : [];
}

function lastUserIndex(turns: readonly { role: string }[]): number {
  return turns.map((turn) => turn.role).lastIndexOf("user");
}

function protocolRoutingHint(message: InputMessage): string {
  const trigger = typeof message.metadata?.protocolTrigger === "string"
    ? message.metadata.protocolTrigger
    : "";
  return trigger
    ? ` \`text\` is the remembered action for protocol "${trigger}". Route that action, not the trigger phrase.`
    : "";
}

function needsGenerativeModel(text: string): boolean {
  const inspects = /\b(telegram|cosa vedi|che vedi|descrivi|descrizione|scrivimi|scrivermi|mandami|mandarmi|dimmi|dirmi|spiegami|raccontami|analizza|guarda)\b/i.test(
    text,
  );
  const acts = /\b(screenshot|schermata|cattura|mac|computer|luce|luci|tv|allarme|apri|chiudi|blocca|spegni|accendi|lock)\b/i.test(
    text,
  );
  if (inspects && acts) return true;
  if (/\b(e poi|and then|poi |then |dopo aver|e anche|and also|e successivamente)\b/i.test(text)) {
    return true;
  }
  const actionVerb =
    /\b(screenshot|schermata|cattura|apri|chiudi|blocca|lock|spegni|accendi|imposta|manda|scrivi|dimmi|descrivi|esegui)\b/i;
  const clauses = text.split(/\s+(?:e|and)\s+/i);
  return clauses.length >= 2 && clauses.filter((clause) => actionVerb.test(clause)).length >= 2;
}

function preferRequestedOutput(
  text: string,
  outputs: readonly OutputTarget[],
  selected: string,
): string {
  const send = /\b(?:invi\w*|inoltr\w*|mand\w*|spedisc\w*|scriv\w*|rispond\w*|send|forward|post|reply)\b[^.!?:;\n]{0,80}\b(?:su|via|in|on|to)\s+telegram\b/i;
  const negated = /\b(?:non|mai|not|never|don't)\b/i;

  if (negated.test(text) || !send.test(text)) return selected;

  return outputs.some((output) => output.channel === "telegram") ? "telegram" : selected;
}

function acknowledgement(channel: string): string {
  return channel.toLowerCase() === "telegram"
    ? "Messaggio inviato su Telegram."
    : `Message sent to ${channel}.`;
}
