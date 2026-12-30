import { createHash } from "node:crypto";
import { readFile, realpath, stat } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import type { ApprovalSubject } from "@plaios/core/domain";
import { onlyReads } from "./reads.js";

/** Interpreters whose first argument is a script, with the options that load no other code. */
const interpreters: readonly (readonly [name: RegExp, options: RegExp])[] = [
  [/^python(?:\d+(?:\.\d+)?)?$/, /^-[IBuEsSOq]+$/],
  [/^(?:ba|z|da)?sh$/, /^-[eulx]+$/],
  [/^node$/, /^--(?:no-warnings|enable-source-maps|experimental-strip-types)$/],
  [/^(?:ruby|perl)$/, /^-w$/],
];
const SYSTEM_FOLDERS = new Set(["/bin", "/sbin", "/usr/bin", "/usr/sbin", "/usr/local/bin"]);
/** A program that was installed, such as npx or pip, does whatever its arguments say. */
const INSTALLED = /^\/(?:usr|lib|opt|snap|etc)\/|\/(?:s?bin|node_modules)\//;
const MAX_SCRIPT_BYTES = 5 * 1024 * 1024;

/** What the owner reads before allowing a command, and what "always" would cover. */
export async function subjectOf(command: string, args: readonly string[], cwd: string): Promise<ApprovalSubject> {
  const preview = commandLine(command, args);

  return {
    readOnly: onlyReads(command, args, cwd),
    preview,
    scope: await scriptScope(command, args, cwd) ?? {
      key: JSON.stringify(["command", cwd, command, ...args]),
      label: preview,
    },
  };
}

/**
 * A script keeps its permission with any arguments, so a nightly job can pass today's date.
 * The key holds its contents: once the script changes, the owner decides again.
 */
async function scriptScope(command: string, args: readonly string[], cwd: string): Promise<ApprovalSubject["scope"]> {
  const name = SYSTEM_FOLDERS.has(dirname(command)) ? basename(command) : command;
  const interpreter = interpreters.find(([pattern]) => pattern.test(name));
  const at = interpreter ? args.findIndex((argument) => !interpreter[1].test(argument)) : -1;
  const file = interpreter ? args[at] : command.includes("/") ? command : undefined;

  // An option here, such as -c, carries the code itself.
  if (!file || file.startsWith("-")) return;

  try {
    const path = await realpath(resolve(cwd, file));

    if (INSTALLED.test(path)) return;

    const { size } = await stat(path);

    if (size > MAX_SCRIPT_BYTES) return;

    const contents = await readFile(path);

    if (!interpreter && contents.subarray(0, 2).toString() !== "#!") return;

    const options = interpreter ? args.slice(0, at) : [];
    const digest = createHash("sha256").update(contents).digest("hex");

    return {
      key: JSON.stringify(["script", interpreter ? name : "", ...options, path, digest]),
      label: `${interpreter ? commandLine(name, [path]) : commandLine(path, [])} con qualsiasi argomento`,
    };
  } catch {
    // No such file: the command will say so itself.
    return;
  }
}

/** The command as it would be typed in a shell. */
function commandLine(command: string, args: readonly string[]): string {
  return [command, ...args].map(quoted).join(" ");
}

function quoted(word: string): string {
  return /^[\w@%+=:,./~-]+$/.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`;
}
