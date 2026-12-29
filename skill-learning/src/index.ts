import type {
  Capability,
  CapabilityExecutionContext,
  CapabilityResult,
  ContextFragment,
  ContextProvider,
  DatabaseRecord,
  DatabaseStructure,
  EventInput,
  InputMessage,
  MainContext,
  MainContributor,
  MainSummary,
  TurnTrace,
} from "@plaios/core/domain";
import {
  manifest,
  validInput,
  type SkillLearningOptions,
  type SkillsData,
  type SkillsInput,
  type SkillSummary,
} from "./contracts.js";
import {
  details,
  identified,
  match,
  observe,
  requestText,
  review,
  ReviewError,
  summarize,
  turnKey,
  validUser,
  type Offered,
  type Profile,
  type Review,
} from "./learning.js";

export type {
  ReviewedSkill,
  SkillLearningOptions,
  SkillRevision,
  SkillsData,
  SkillsInput,
  SkillSummary,
} from "./contracts.js";

export interface SkillsOutput {
  skills: SkillSummary[];
}

const structure: DatabaseStructure = {
  tables: {
    profiles: {
      columns: {
        id: { type: "string", required: true },
        profile: { type: "json", required: true },
      },
    },
  },
};

interface Row extends DatabaseRecord {
  id: string;
  profile: Profile;
}

const changes = {
  approve: "skill.approved",
  dismiss: "skill.dismissed",
  pause: "skill.paused",
  rollback: "skill.rolled_back",
  feedback: "skill.feedback",
};

function failure(code: string, message: string, retryable = false): CapabilityResult<never> {
  return { success: false, error: { code, message, retryable } };
}

export class SkillLearningProvider implements ContextProvider, Capability<SkillsInput, SkillsOutput>, MainContributor {
  readonly manifest = manifest;
  private readonly owner?: string;
  private readonly offered = new Map<string, Offered>();
  private readonly pending = new Map<string, Promise<void>>();
  private ready?: Promise<void>;

  constructor(private readonly options: SkillLearningOptions) {
    if (!options.database) throw new Error("Skill Learning requires a database.");

    this.owner = validUser(options.ownerId) ? options.ownerId : undefined;
  }

  uiComponents() { return []; }

  docs() {
    return `# manage_skills
Inspect this user's observed procedures and their success counts.
Call {"action":"list","id":null,"revision":null} or use "suggestions" for pending versions.
Use "show" with an id and null revision. On explicit request, pause the active revision
or dismiss a pending suggestion by passing its exact id and revision.
Only the owner can approve, resume or roll back a version in Skill Learning.
A checklist never authorizes tools. Never infer consent from a successful run.`;
  }

  async contextFor(message: InputMessage): Promise<readonly ContextFragment[]> {
    if (!identified(message)) return [];

    const key = turnKey(message);
    this.offered.delete(key);
    const text = requestText(message);
    if (!text) return [];

    const candidate = match(await this.load(message.userId), message.userId, text);
    if (!candidate) return [];

    this.offered.set(key, candidate.offer);
    if (this.offered.size > 256) this.offered.delete(this.offered.keys().next().value!);

    return [candidate.fragment];
  }

  async recordTurn(message: InputMessage, _answer: string, trace: TurnTrace): Promise<void> {
    if (!identified(message)) return;

    const key = turnKey(message);
    const offered = this.offered.get(key);
    this.offered.delete(key);
    const proposal = await this.change(message.userId, (profile) => observe(profile, message, trace, offered));
    if (!proposal) return;

    await this.notify({ type: "skill.proposed", userId: message.userId, data: { ...proposal } });
  }

  async execute(input: SkillsInput, context: CapabilityExecutionContext): Promise<CapabilityResult<SkillsOutput>> {
    if (context.metadata?.guest) return failure("GUEST_DENIED", "Guest access is disabled.");

    const user = context.userId;
    if (!validUser(user)) return failure("IDENTITY_REQUIRED", "An identified user is required.");

    if (!validInput(input)) return failure("VALIDATION_ERROR", "Check the action, id and revision.");

    try {
      context.signal?.throwIfAborted();

      if (input.action === "pause" || input.action === "dismiss") {
        const updated = await this.update(user, {
          action: input.action,
          id: input.id!,
          version: input.revision!,
        }, context.signal);

        return { success: true, data: { skills: [updated] } };
      }

      const profile = await this.load(user);
      const skills = profile.flows.filter((flow) => flow.revisions.length).map(summarize);
      if (input.action === "show") {
        const found = skills.find((skill) => skill.id === input.id);
        if (!found) return failure("SKILL_NOT_FOUND", "This skill is unavailable.");

        return { success: true, data: { skills: [found] } };
      }

      const visible = input.action === "suggestions" ? skills.filter((skill) => skill.pending) : skills;

      return { success: true, data: { skills: visible } };
    } catch (error) {
      if (context.signal?.aborted) return failure("ABORTED", "Skill request cancelled.");

      if (error instanceof ReviewError) return failure("REVISION_UNAVAILABLE", error.message);

      return failure("SKILLS_STORAGE_ERROR", "Could not access Skill Learning.", true);
    }
  }

  async mainSummary({ userId, signal, locale }: MainContext): Promise<MainSummary> {
    signal?.throwIfAborted();
    const title = "Skill Learning";

    if (!validUser(userId) || (this.owner && this.owner !== userId)) {
      return { title, status: "idle", items: [], metrics: [] };
    }

    const it = locale === "it";
    const { flows } = await this.load(userId);
    const active = flows.filter((flow) => flow.active).length;
    const pending = flows.map(summarize).filter((skill) => skill.pending);
    const description = pending.length || active
      ? "Solo le procedure approvate forniscono contesto."
      : "Ripeti una procedura per ricevere una proposta.";

    return {
      title,
      ...(it && { icon: "graduation-cap" }),
      status: pending.length ? "attention" : active ? "ok" : "idle",
      description: it ? description : "Only approved versions can provide context.",
      metrics: [
        { label: it ? "Attive" : "Active", value: active },
        { label: it ? "Da valutare" : "To review", value: pending.length },
      ],
      items: pending.slice(0, 4).map((skill) => ({
        id: skill.id,
        title: skill.steps.join(" → "),
        detail: it ? `Valuta la versione ${skill.pending}` : "Review v" + skill.pending,
        status: "pending",
      })),
    };
  }

  async microfrontendData(): Promise<SkillsData> {
    const owner = this.owner;
    if (!owner) return { configured: false, skills: [] };

    const apply = async (change: Review) => {
      await this.update(owner, change);

      return this.microfrontendData();
    };
    const { flows } = await this.load(owner);

    return {
      configured: true,
      skills: flows.filter((flow) => flow.revisions.length).map(details),
      actions: {
        refresh: () => this.microfrontendData(),
        approve: (id, version) => apply({ action: "approve", id, version }),
        dismiss: (id, version) => apply({ action: "dismiss", id, version }),
        pause: (id, version) => apply({ action: "pause", id, version }),
        rollback: (id, version, current) => apply({ action: "rollback", id, version, current }),
        feedback: (id, version, helpful) => apply({ action: "feedback", id, version, helpful }),
      },
    };
  }

  async close() {
    this.offered.clear();
    await Promise.all(this.pending.values());
  }

  private async update(user: string, change: Review, signal?: AbortSignal) {
    const skill = await this.change(user, (profile) => {
      signal?.throwIfAborted();

      return summarize(review(profile, change));
    });
    await this.notify({
      type: changes[change.action],
      userId: user,
      data: { id: skill.id, version: change.version },
    });

    return skill;
  }

  private async load(user: string): Promise<Profile> {
    try {
      this.ready ??= this.options.database.init(structure).catch((error: unknown) => {
        this.ready = undefined;
        throw error;
      });
      await this.ready;
      const row = await this.options.database.get<Row>("profiles", user);

      return row?.profile ?? { flows: [], recent: [], previous: [] };
    } catch {
      throw new Error("Could not read the skill profile.");
    }
  }

  // Keep the entire per-user change atomic within one live plugin instance.
  private async change<T>(user: string, mutate: (profile: Profile) => T): Promise<T> {
    const request = (this.pending.get(user) ?? Promise.resolve()).then(async () => {
      const profile = await this.load(user);
      const result = mutate(profile);

      try {
        await this.options.database.set<Row>("profiles", user, { id: user, profile });
      } catch {
        throw new Error("Could not save the skill profile.");
      }

      return result;
    });

    const done = request.then(() => undefined, () => undefined);
    this.pending.set(user, done);

    try {
      return await request;
    } finally {
      if (this.pending.get(user) === done) this.pending.delete(user);
    }
  }

  private async notify(event: EventInput) {
    try {
      await this.options.events?.publish(event);
    } catch {
      console.warn("Skill Learning saved a change but could not publish its event.");
    }
  }
}
