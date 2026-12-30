import { T3ToolError, type T3Client } from "./client.js";

export interface Machine {
  name: string;
  client: T3Client;
}

export interface ChatLine {
  from: "person" | "agent";
  at: string;
  text: string;
}

/** What a chat gained since the diary last read it. */
export interface ChatUpdate {
  id: string;
  machine: string;
  project: string;
  title: string;
  state: string;
  /** The stamp T3 gave the whole chat. It moves even when nobody wrote, for example on archiving. */
  updatedAt: string;
  /** When the last line read was written. */
  readAt: string;
  /** Empty when there is nothing about the owner's work. */
  lines: ChatLine[];
}

export interface ReadChat {
  updatedAt: string;
  readAt: string;
}

interface Project {
  id: string;
  title: string;
  workspaceRoot: string;
}

interface Thread {
  threadId: string;
  projectId: string;
  title: string;
  createdBy: string;
  status: string;
  waitingForInput?: boolean;
  updatedAt: string;
}

interface Item {
  type: string;
  createdBy: string;
  visibility: string;
  status: string;
  runId: string | null;
  itemId: string;
  text: string | null;
  updatedAt: string;
}

interface Page<T> {
  items: readonly T[];
  next: number | null;
}

const PAGE = 100;
/** Enough for a busy hour. A longer silence keeps the newest messages. */
const MESSAGE_PAGES = 4;
const LIST_PAGES = 10;
const MESSAGE_CHARS = 1_500;
/** T3 keeps the chats without a project in one folder. They have nothing else in common. */
const NO_PROJECT_FOLDER = "/.t3/scratch";

/** Reads the chats of one machine that changed since `since`, oldest activity first. */
export async function changedChats(
  { name, client }: Machine,
  known: (id: string) => ReadChat | undefined,
  since: Date,
  signal: AbortSignal,
): Promise<ChatUpdate[]> {
  const projects = new Map((await pages<Project>(client, "t3_project_list", "projects", {}, signal))
    .map((project) => [project.id, project]));
  const threads = await pages<Thread>(
    client,
    "t3_thread_list",
    "threads",
    { allProjects: true, includeSubagents: false },
    signal,
    (thread) => Date.parse(thread.updatedAt) >= since.getTime(),
  );
  const updates: ChatUpdate[] = [];

  for (const thread of threads) {
    const id = `${name}:${thread.threadId}`;
    const read = known(id);

    if (read?.updatedAt === thread.updatedAt) continue;

    const from = Math.max(since.getTime(), read ? Date.parse(read.readAt) : 0);
    const items = await newItems(client, thread.threadId, from, signal).catch((error: unknown) => {
      // A chat deleted while the list was being read must not hide the others.
      if (error instanceof T3ToolError) return undefined;

      throw error;
    });

    if (!items) continue;

    const lines = conversation(items);
    const project = projects.get(thread.projectId);
    const loose = !project || project.workspaceRoot.replaceAll("\\", "/").endsWith(NO_PROJECT_FOLDER);
    // A scheduled check or another agent's task is not the owner's work until they write in it.
    const owned = thread.createdBy === "user" || lines.some((line) => line.from === "person");

    updates.push({
      id,
      machine: name,
      project: loose ? thread.title : project.title,
      title: thread.title,
      state: thread.waitingForInput ? "waiting for the person" : thread.status,
      updatedAt: thread.updatedAt,
      readAt: items.at(-1)?.updatedAt ?? read?.readAt ?? thread.updatedAt,
      lines: owned ? lines : [],
    });
  }

  return updates.sort((left, right) => Date.parse(left.readAt) - Date.parse(right.readAt));
}

async function pages<T>(
  client: T3Client,
  tool: string,
  key: string,
  args: Record<string, unknown>,
  signal: AbortSignal,
  keep: (item: T) => boolean = () => true,
): Promise<T[]> {
  const found: T[] = [];
  let cursor: number | null = 0;

  for (let count = 0; cursor !== null && count < LIST_PAGES; count += 1) {
    const page: Page<T> = pageOf<T>(await client.call(tool, { ...args, limit: PAGE, cursor }, signal), key);
    const kept = page.items.filter(keep);
    found.push(...kept);

    // Newest first: a page with nothing recent ends the search.
    cursor = kept.length ? page.next : null;
  }

  return found;
}

function pageOf<T>(response: unknown, key: string): Page<T> {
  const body = response as Record<string, unknown> | null;
  const items = body?.[key];

  if (!Array.isArray(items)) throw new Error(`T3 Code returned no ${key}`);

  return { items, next: typeof body?.nextCursor === "number" ? body.nextCursor : null };
}

/** The finished messages written after `from`, oldest first. */
async function newItems(client: T3Client, threadId: string, from: number, signal: AbortSignal): Promise<Item[]> {
  const found: Item[] = [];
  let before: number | undefined;

  for (let count = 0; count < MESSAGE_PAGES; count += 1) {
    const response = await client.call("t3_thread_read", {
      threadId,
      limit: PAGE,
      maxCharsPerItem: MESSAGE_CHARS,
      ...(before === undefined ? {} : { beforePosition: before }),
    }, signal) as { items?: Item[]; earlierPosition?: number | null };
    const items = response.items ?? [];
    const fresh = items.filter((item) => Date.parse(item.updatedAt) > from);
    found.unshift(...fresh);

    if (fresh.length < items.length || !items.length || typeof response.earlierPosition !== "number") break;

    before = response.earlierPosition;
  }

  return found.filter((item) => item.status === "completed" && item.visibility === "local");
}

/** What the person wrote, and only the last thing the agent said in each run. */
function conversation(items: readonly Item[]): ChatLine[] {
  const last = new Map(items
    .filter((item) => item.type === "assistant_message" && item.text?.trim())
    .map((item) => [item.runId ?? item.itemId, item.itemId]));

  return items.flatMap((item): ChatLine[] => {
    const text = item.text?.trim();

    if (!text) return [];

    const line = { at: item.updatedAt, text: withoutSecrets(text) };

    if (item.type === "user_message" && item.createdBy === "user") return [{ from: "person", ...line }];

    if (last.get(item.runId ?? item.itemId) === item.itemId) return [{ from: "agent", ...line }];

    return [];
  });
}

const SECRETS = [
  /-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)/g,
  /\b(?:sk|pk|rk|whsec|hf|npm|glpat|github_pat|xox[a-z]|gh[pousr])[-_][A-Za-z0-9_-]{16,}/g,
  /\b(?:AKIA|AIza)[A-Za-z0-9_-]{16,}/g,
  /\beyJ[\w-]{8,}\.[\w-]{8,}(?:\.[\w-]+)?/g,
  // The password inside an address such as postgres://user:password@host.
  /(?<=:\/\/[^\s:/@]*:)[^\s@/]+(?=@)/g,
  /(?<=\b(?:password|passwd|pwd|passphrase|secret|token|api[-_ ]?key|bearer|pin|otp|codice|code)\b["']?\s*(?:[:=]|è|is)?\s*["']?)[^\s"',;]*\d[^\s"',;]{3,}/giu,
  /\b[a-f0-9]{32,}\b/gi,
  /\b(?=\w*\d)(?=\w*[A-Z])(?=\w*[a-z])[\w+]{32,}={0,2}/g,
];

/** Chats often hold pasted keys. They must reach neither the model nor the memory. */
export function withoutSecrets(text: string): string {
  return SECRETS.reduce((result, pattern) => result.replace(pattern, "[hidden]"), text);
}
