import type {
  Capability,
  CapabilityExecutionContext,
  CapabilityResult,
  DatabaseRecord,
  DatabaseStructure,
  HomeContext,
  HomeContributor,
  HomeItem,
  MainContext,
  MainContributor,
  MainSummary,
} from "@plaios/core/domain";
import { change, CrmError, search, validate } from "./contacts.js";
import type {
  Contact,
  CrmDashboard,
  PersonalCrmInput,
  PersonalCrmOptions,
  PersonalCrmOutput,
} from "./contracts.js";
import { docs, manifest } from "./manifest.js";
import { priorities } from "./view.js";

export type {
  Contact,
  CrmDashboard,
  FollowUp,
  PersonalCrmInput,
  PersonalCrmOptions,
  PersonalCrmOutput,
  Priority,
} from "./contracts.js";

interface ContactRow extends DatabaseRecord {
  id: string;
  owner: string;
  updatedAt: string;
  contact: Contact;
}

const day = 24 * 60 * 60 * 1_000;
const structure: DatabaseStructure = {
  tables: {
    contacts: {
      primaryKey: "id",
      columns: {
        id: { type: "string", required: true },
        owner: { type: "string", required: true },
        updatedAt: { type: "string", required: true },
        contact: { type: "json", required: true },
      },
      indexes: [{ columns: ["owner", "updatedAt"] }],
    },
  },
};

function identified(userId: unknown): userId is string {
  return typeof userId === "string" && userId.length > 0 && userId.length <= 256
    && userId === userId.trim() && !/[\p{Cc}\p{Cf}]/u.test(userId)
    && !/^(?:guest|anon|anonymous)$/i.test(userId);
}

function checkSignal(signal?: AbortSignal) {
  if (signal?.aborted) {
    throw new CrmError("CRM request cancelled.", "ABORTED");
  }
}

type Change = ReturnType<typeof change>;

export class PersonalCrmCapability implements Capability<PersonalCrmInput, PersonalCrmOutput>, MainContributor, HomeContributor {
  readonly manifest = manifest;
  private ready?: Promise<void>;
  private readonly pending = new Map<string, Promise<Change>>();

  constructor(private readonly options: PersonalCrmOptions) {
    if (!options.database) {
      throw new Error("Personal CRM requires a database.");
    }
  }

  uiComponents() { return []; }
  docs() { return docs; }

  async execute(
    input: PersonalCrmInput,
    context: CapabilityExecutionContext,
  ): Promise<CapabilityResult<PersonalCrmOutput>> {
    const { userId, signal } = context;
    try {
      if (context.metadata?.guest) {
        throw new CrmError("Guests cannot use Personal CRM.", "GUEST_DENIED");
      }

      if (!identified(userId)) {
        throw new CrmError("Personal CRM requires an identified user.", "IDENTITY_REQUIRED");
      }

      validate(input);
      checkSignal(signal);
      await this.initialize();
      checkSignal(signal);

      if (input.action === "list" || input.action === "search") {
        const all = await this.all(userId);
        const matches = input.action === "list" ? all : search(all, input.query);
        const contacts = matches.map(({ id, name, context, updatedAt }) => ({ id, name, context, updatedAt }));

        return { success: true, data: { contacts } };
      }

      if (input.action === "show") {
        const contact = await this.find(userId, input.contactId!);

        return { success: true, data: { contact } };
      }

      if (input.action === "priorities") {
        return { success: true, data: { priorities: priorities(await this.all(userId)) } };
      }

      const { contact, type, correlationId } = await this.write(userId, input, signal);

      // Publish outside the write queue so a subscriber can read or edit the same contact.
      try {
        await this.options.events?.publish({ type, userId, correlationId });
      } catch {
        console.warn("[personal-crm] Saved the edit, but event delivery failed.");
      }

      return { success: true, data: { contact } };
    } catch (error) {
      if (error instanceof CrmError) {
        return { success: false, error: { code: error.code, message: error.message, retryable: false } };
      }

      return {
        success: false,
        error: {
          code: "CRM_STORAGE_ERROR",
          message: "Could not confirm the change. Check the contact before retrying.",
          retryable: false,
        },
      };
    }
  }

  async mainSummary({ userId, signal, locale }: MainContext): Promise<MainSummary> {
    const title = "Personal CRM";

    if (!identified(userId) || signal?.aborted || (this.options.ownerId && userId !== this.options.ownerId)) {
      return { title, status: "idle" };
    }

    const it = locale === "it";
    const contacts = await this.all(userId);
    const upcoming = priorities(contacts);
    const overdue = upcoming.filter((item) => item.overdue).length;
    const overdueLabel = it ? "In ritardo" : "Overdue";
    const description = contacts.length
      ? "Contatti da risentire entro i prossimi sette giorni."
      : "Aggiungi un contatto e scegli quando risentirlo.";

    return {
      title,
      ...(it && { icon: "contact" }),
      status: overdue ? "attention" : contacts.length ? "ok" : "idle",
      description: it ? description : "Open follow-ups through the next seven days.",
      metrics: [
        { label: it ? "Contatti" : "Contacts", value: contacts.length },
        { label: overdueLabel, value: overdue },
        { label: it ? "Prossimi 7 giorni" : "Next 7 days", value: upcoming.length - overdue },
      ],
      items: upcoming.slice(0, 5).map((item) => ({
        id: item.followUpId,
        title: item.name,
        ...(it && { time: { at: item.dueAt, label: item.overdue ? "In ritardo dal" : "Da risentire il" } }),
        detail: item.dueAt,
        status: item.overdue ? overdueLabel : it ? "In programma" : "Upcoming",
      })),
    };
  }

  /** What is due by tomorrow waits for the owner; the rest of the week is only a reminder. */
  async homeItems({ userId, signal }: HomeContext): Promise<HomeItem[]> {
    if (!identified(userId) || signal?.aborted || userId !== this.options.ownerId) return [];

    return priorities(await this.all(userId)).map((item) => {
      const soon = Date.parse(item.dueAt) <= Date.now() + day;
      const mine = item.responsible === "me";

      return {
        id: item.followUpId,
        kind: soon ? "todo" : "scheduled",
        title: mine ? `Risentire ${item.name}` : `${item.name} deve risponderti`,
        detail: item.note,
        at: item.dueAt,
        prompt: `Aiutami con ${item.name}: ${item.note}. Prepara una bozza di messaggio, senza inviarla.`,
      };
    });
  }

  async settleHomeItem({ userId }: HomeContext, id: string): Promise<boolean> {
    if (!identified(userId) || userId !== this.options.ownerId) return false;

    const item = priorities(await this.all(userId)).find(({ followUpId }) => followUpId === id);
    if (!item) return false;

    const result = await this.execute(
      { action: "complete", contactId: item.contactId, followUpId: id },
      { userId, runId: "home", callId: "complete", startedAt: new Date() },
    );

    return result.success;
  }

  async microfrontendData(): Promise<CrmDashboard> {
    const userId = this.options.ownerId;
    if (!identified(userId)) return { ownerConfigured: false, contacts: [], priorities: [] };

    const contacts = await this.all(userId);

    return {
      ownerConfigured: true,
      contacts,
      priorities: priorities(contacts),
      actions: {
        refresh: () => this.microfrontendData(),
        apply: async (input) => {
          const result = await this.execute(input, {
            userId,
            runId: "personal-crm-ui",
            callId: "apply",
            startedAt: new Date(),
          });
          if (!result.success) throw new Error(result.error.message);

          if (!("contact" in result.data)) throw new Error("Choose a contact edit.");

          return result.data.contact;
        },
      },
    };
  }

  initialize() {
    this.ready ??= this.options.database.init(structure).catch(() => {
      this.ready = undefined;
      throw new CrmError("Could not open Personal CRM storage.", "CRM_STORAGE_ERROR");
    });

    return this.ready;
  }

  private async all(owner: string): Promise<Contact[]> {
    await this.initialize();
    const rows = await this.options.database.get<ContactRow>("contacts", {
      where: { owner },
      orderBy: [{ field: "updatedAt", direction: "desc" }],
    }).catch(() => {
      throw new CrmError("Could not load contacts.", "CRM_STORAGE_ERROR");
    });

    return rows.map(({ contact }) => contact);
  }

  private async find(owner: string, id: string) {
    const [row] = await this.options.database.get<ContactRow>("contacts", { where: { owner, id } });
    if (!row) {
      throw new CrmError("Contact not found.", "CONTACT_NOT_FOUND");
    }

    return row.contact;
  }

  private async write(owner: string, input: PersonalCrmInput, signal?: AbortSignal) {
    // A contact and its history change in one write, even for overlapping tool and web edits.
    const previous = this.pending.get(owner) ?? Promise.resolve();
    const operation = previous.catch(() => undefined).then(async () => {
      checkSignal(signal);
      const current = input.action === "create" ? undefined : await this.find(owner, input.contactId!);
      const result = change(input, current);
      const { contact } = result;
      const row = { id: contact.id, owner, updatedAt: contact.updatedAt, contact };
      checkSignal(signal);

      if (current) await this.options.database.set("contacts", contact.id, row);
      else await this.options.database.add("contacts", row);

      return result;
    });

    this.pending.set(owner, operation);
    try {
      return await operation;
    } finally {
      if (this.pending.get(owner) === operation) this.pending.delete(owner);
    }
  }
}
