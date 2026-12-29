import { randomUUID } from "node:crypto";
import { constants, realpathSync, type Stats } from "node:fs";
import fs from "node:fs/promises";
import { basename, dirname, join } from "node:path";

type Changes = ReadonlyMap<string, string | null>;
type Values = Map<string, string>;

const pending = new Map<string, Promise<Values>>();

// Multiple adapters can point at the same file. Each edit starts from the previous commit.
export async function updateDotenv(filePath: string, changes: Changes): Promise<Values> {
  const path = join(realpathSync(dirname(filePath)), basename(filePath));
  const previous = pending.get(path);
  const save = () => applyChanges(path, changes);
  const current = previous ? previous.then(save, save) : save();
  pending.set(path, current);

  try {
    return await current;
  } finally {
    if (pending.get(path) === current) pending.delete(path);
  }
}

async function applyChanges(path: string, changes: Changes): Promise<Values> {
  const original = await fileStatus(path);
  const source = original ? await readSource(path) : "";
  const updated = editSource(source, changes);

  if (updated !== source) await replaceFile(path, original, updated);

  return parseDotenv(updated);
}

async function statIfPresent(path: string): Promise<Stats | undefined> {
  return fs.lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;

    return undefined;
  });
}

function sameFile(original: Stats | undefined, current: Stats | undefined): boolean {
  return original?.dev === current?.dev && original?.ino === current?.ino;
}

async function fileStatus(path: string): Promise<Stats | undefined> {
  const status = await statIfPresent(path);

  if (!status) return undefined;

  if (!status.isFile() || status.nlink !== 1) {
    throw new Error("Cannot edit a linked or non-regular environment file");
  }

  return status;
}

async function readSource(path: string): Promise<string> {
  const file = await fs.open(path, constants.O_RDONLY | constants.O_NOFOLLOW);

  try {
    return await file.readFile("utf8");
  } finally {
    await file.close();
  }
}

async function replaceFile(path: string, original: Stats | undefined, contents: string): Promise<void> {
  const temporary = join(dirname(path), ".plaios-env-" + randomUUID() + ".tmp");
  // Exclusive creation happens before cleanup is armed. Never remove a pre-existing path.
  const file = await fs.open(temporary, "wx", 0o600);
  let created: Stats | undefined;

  try {
    try {
      created = await file.stat();
      await file.writeFile(contents, "utf8");
      await file.sync();
    } finally {
      await file.close();
    }

    const staged = await fileStatus(temporary);

    if (!sameFile(created, staged)) throw new Error("Temporary environment file was replaced");

    const current = await fileStatus(path);

    if (!sameFile(original, current) || original?.ctimeMs !== current?.ctimeMs || original?.size !== current?.size) {
      throw new Error("Environment file changed during save. Please retry");
    }

    await fs.rename(temporary, path);
  } catch (error) {
    if (created && sameFile(created, await statIfPresent(temporary))) await fs.unlink(temporary);

    throw error;
  }
}

// Keep comments, unrelated assignments and host-owned values byte-for-byte intact.
function editSource(source: string, changes: Changes): string {
  const newline = source.includes("\r\n") ? "\r\n" : "\n";
  const remaining = new Map(changes);
  const lines: string[] = [];

  for (const line of source.split(/(?<=\n)/)) {
    if (!line) continue;

    const key = assignmentKey(line);

    if (!key || !changes.has(key)) {
      lines.push(line);
      continue;
    }

    const value = remaining.get(key);

    if (value != null) lines.push(key + "=" + quoteEnv(value) + newline);

    // Updating or deleting a repeated key must also remove the shadowed assignments.
    remaining.delete(key);
  }

  for (const [key, value] of remaining) {
    if (value === null) continue;

    if (lines.length && !lines.at(-1)?.endsWith("\n")) lines.push(newline);

    lines.push(key + "=" + quoteEnv(value) + newline);
  }

  return lines.join("");
}

function assignmentKey(line: string): string | undefined {
  const separator = line.indexOf("=");

  if (separator <= 0 || line.trimStart().startsWith("#")) return undefined;

  return line.slice(0, separator).trim() || undefined;
}

export function parseDotenv(contents: string): Values {
  const values: Values = new Map();

  for (const line of contents.split(/\r?\n/)) {
    const key = assignmentKey(line);

    if (key) values.set(key, unquoteEnv(line.slice(line.indexOf("=") + 1).trim()));
  }

  return values;
}

function unquoteEnv(value: string): string {
  if (value.startsWith("'") && value.endsWith("'")) return value.slice(1, -1);

  if (!value.startsWith('"') || !value.endsWith('"')) return value;

  // quoteEnv writes JSON strings. Handwritten dotenv values can also contain literal backslashes.
  try {
    return JSON.parse(value);
  } catch {
    return value.slice(1, -1);
  }
}

function quoteEnv(value: string): string {
  return /^[A-Za-z0-9_./:@+-]*$/.test(value) ? value : JSON.stringify(value);
}
