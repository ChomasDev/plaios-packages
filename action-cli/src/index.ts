import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type {
  ApprovalSubject,
  Capability,
  CapabilityExecutionContext,
  CapabilityManifest,
  CapabilityResult,
  Environment,
} from "@plaios/core/domain";
import { listsProcesses, onlyReads, readingCommands } from "./reads.js";
import { subjectOf } from "./subject.js";

export interface RunCLICommandInput {
  command: string;
  args: readonly string[];
}

export interface RunCLICommandOutput {
  /** 0 means that the command succeeded. 124: stopped at the time limit. 127: no such command. */
  exitCode: number;
  stdout: string;
  stderr: string;
}

/** `full` runs anything, `read-only` runs inspection tools on any path, `allowlist` runs only `allowedCommands` inside the workspace. */
export type CLIMode = "full" | "read-only" | "allowlist";

export interface RunCLICommandCapabilityOptions {
  mode?: CLIMode | string;
  allowedCommands?: readonly string[] | string;
  cwd?: string;
  env: Environment;
  timeoutMs?: number;
  maxOutputBytes?: number;
}

const COMMON_DOCS = `
## Inputs
No shell unless you start one: one executable, arguments as separate strings.
- \`{"command": "df", "args": ["-h"]}\`
- \`{"command": "ps", "args": ["-eo", "pid,comm,pcpu,pmem", "--sort=-pcpu"]}\`

## Limits and failures
- A command that ran always returns \`exitCode\`, \`stdout\` and \`stderr\`. Anything but 0 means that it failed: read stderr, fix the command and try again. 124 is the time limit, 127 a command that is not installed.
- Output is truncated past the configured size.
- The host's keys and tokens are never passed to the command.
- Not for Macs or other paired computers (use \`control_remote_computer\`), not for Home Assistant.
`;

const MODE_DOCS: Record<CLIMode, string> = {
  full: `# run_cli_command

Runs any executable on the PLAIOS server, as the user the server runs as. For pipes, redirects or several commands, run a shell: \`{"command": "bash", "args": ["-lc", "df -h | sort -k5 -r"]}\`.

## Approval
- A command that only reads starts at once when it is called directly: ls, cat, head, tail, grep, find, stat, du, df, free, ps, top, ss, ip, journalctl, \`systemctl status\`, \`docker ps\` or \`docker logs\`. The same command inside \`bash -lc\` waits for the owner, so call it directly and make several calls instead of a pipe.
- Everything else may wait for the owner. Send the real command: do not ask for permission in the chat first, because the owner sees the exact command with the buttons to allow it.
- A script file with a permanent permission starts with any arguments. Prefer \`python3 /path/script.py …\` or \`bash /path/script.sh …\` to code written inline when the owner will need it again.
`,
  "read-only": `# run_cli_command

Runs read-only inspection tools on the PLAIOS server, on any path: files (ls, cat, head, tail, grep, find, stat, wc, du), system (df, free, uname, uptime, lscpu, lsblk, sensors, smartctl, ps, top), network (ip, ss), services (systemctl status/list-units, journalctl) and Docker (docker ps/images/stats/logs). No shell, no pipes; commands that change things and files that usually hold keys are refused with \`COMMAND_NOT_ALLOWED\` or \`ARGUMENT_NOT_ALLOWED\`.
`,
  allowlist: `# run_cli_command

Runs one executable from the operator's allowlist (the \`command\` description lists them), only inside the PLAIOS workspace: ls/find/stat/du cannot take absolute paths or \`..\`, find cannot run actions, ps cannot show environments, date cannot set the clock. Do not retry \`COMMAND_NOT_ALLOWED\` with variants; tell the user.
`,
};

const manifest: CapabilityManifest = {
  id: "cli.run-command",
  version: "1.1.0",
  name: "run_cli_command",
  description:
    "Runs one allowlisted executable on the PLAIOS server, without a shell. Use it to find or list workspace files, list installed packages, inspect processes, or check disk, memory, OS, folder, user, or date. Only the executables listed in the command field are accepted.",
  inputSchema: {
    type: "object",
    properties: {
      command: {
        type: "string",
        description:
          "Executable name: echo, pwd, ls, whoami, date, find, stat, df, du, free, uname, ps, which, whereis, or dpkg-query.",
      },
      args: {
        type: "array",
        items: { type: "string" },
        description: "Arguments passed directly to the executable.",
      },
    },
    required: ["command", "args"],
    additionalProperties: false,
  },
  outputSchema: {
    type: "object",
    properties: {
      exitCode: { type: "integer", description: "0 means success." },
      stdout: { type: "string" },
      stderr: { type: "string" },
    },
    required: ["exitCode", "stdout", "stderr"],
    additionalProperties: false,
  },
  permissions: ["cli.execute"],
  tags: ["cli", "command", "local"],
  execution: {
    timeoutMs: 30_000,
    idempotent: false,
  },
  examples: [
    {
      request: "Print hello in the CLI",
      arguments: {
        command: "echo",
        args: ["hello"],
      },
    },
    {
      request: "What is the current folder or repository?",
      arguments: {
        command: "pwd",
        args: [],
      },
    },
    {
      request: "List the files in the current directory",
      arguments: {
        command: "ls",
        args: ["-la"],
      },
    },
    {
      request: "Find a file named config.json in the PLAIOS workspace",
      arguments: {
        command: "find",
        args: [".", "-name", "config.json"],
      },
    },
    {
      request: "What packages are installed on this Debian or Ubuntu server?",
      arguments: {
        command: "dpkg-query",
        args: ["-W", "-f=${binary:Package} ${Version}\\n"],
      },
    },
  ],
};

const execFileAsync = promisify(execFile);

const defaultAllowedCommands = [
  "echo",
  "pwd",
  "ls",
  "whoami",
  "date",
  "find",
  "stat",
  "df",
  "du",
  "free",
  "uname",
  "ps",
  "which",
  "whereis",
  "dpkg-query",
];

const unsafeFindActions = new Set([
  "-delete",
  "-exec",
  "-execdir",
  "-ok",
  "-okdir",
  "-fls",
  "-fprint",
  "-fprint0",
  "-fprintf",
]);

export class RunCLICommandCapability
  implements Capability<RunCLICommandInput, RunCLICommandOutput>
{
  readonly manifest: CapabilityManifest;

  private readonly mode: CLIMode;
  private readonly allowedCommands: ReadonlySet<string>;
  private readonly cwd: string;
  private readonly env: Environment;
  private readonly timeoutMs: number;
  private readonly maxOutputBytes: number;

  constructor(options: RunCLICommandCapabilityOptions) {
    this.mode = parseMode(options.mode);
    this.allowedCommands = new Set(this.mode === "read-only" ? readingCommands : normalizeAllowedCommands(options.allowedCommands));
    this.cwd = options.cwd ?? process.cwd();
    this.env = options.env;
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.manifest = manifestFor(this.mode, [...this.allowedCommands], this.timeoutMs);
    this.maxOutputBytes = Math.max(1_024, Math.trunc(options.maxOutputBytes ?? 32_768));
  }

  uiComponents() {
    return [];
  }

  docs(): string {
    return MODE_DOCS[this.mode] + COMMON_DOCS;
  }

  microfrontendData() {
    return {
      cwd: this.cwd,
      mode: this.mode,
      allowedCommands: this.mode === "full" ? [] : [...this.allowedCommands],
      timeoutMs: this.timeoutMs,
      maxOutputBytes: this.maxOutputBytes,
      shell: false,
      secretEnvironmentForwarded: false,
    };
  }

  /** Lets the owner read the exact command, and lets a gate start the ones that only read. */
  async approvalSubject(input: RunCLICommandInput): Promise<ApprovalSubject> {
    const call = this.parse(input);

    return "code" in call ? {} : subjectOf(call.command, call.args, this.cwd);
  }

  async execute(
    input: RunCLICommandInput,
    context: CapabilityExecutionContext,
  ): Promise<CapabilityResult<RunCLICommandOutput>> {
    const call = this.parse(input);

    if ("code" in call) return failure(call.code, call.message);

    const { command, args } = call;

    if (this.mode !== "full" && !this.allowedCommands.has(command)) {
      return failure("COMMAND_NOT_ALLOWED", `Command "${command}" is not allowed in ${this.mode} mode`);
    }

    if (this.mode === "read-only" && !onlyReads(command, args, this.cwd)) {
      return failure("ARGUMENT_NOT_ALLOWED", `These arguments of ${command} can change something, or open a private file`);
    }

    const argumentError = this.mode === "allowlist" ? validateArguments(command, args) : undefined;

    if (argumentError) return failure("ARGUMENT_NOT_ALLOWED", argumentError);

    try {
      const { stdout, stderr } = await execFileAsync(command, args, {
        cwd: this.cwd,
        env: safeEnvironment(this.env),
        timeout: this.timeoutMs,
        signal: context.signal,
        encoding: "utf8",
        maxBuffer: 16 * 1024 * 1024,
      });

      return this.finished(0, stdout, stderr);
    } catch (error) {
      return this.stopped(error as ExecutionError, command);
    }
  }

  private parse(input: RunCLICommandInput): ParsedCommand | { code: string; message: string } {
    const command = input?.command;
    const args = input?.args;

    if (typeof command !== "string" || !command.trim()) {
      return { code: "VALIDATION_ERROR", message: "Input 'command' is required" };
    }

    if (!Array.isArray(args) || args.some((argument) => typeof argument !== "string")) {
      return { code: "VALIDATION_ERROR", message: "Input 'args' must be an array of strings" };
    }

    // Without a shell nobody else turns "~" into the home folder.
    const home = this.env.getAll().HOME;
    const expand = (word: string) => home && /^~(?:\/|$)/.test(word) ? home + word.slice(1) : word;

    return { command: expand(command.trim()), args: args.map(expand) };
  }

  /** A command that ended badly is still an answer: its output says what to change before trying again. */
  private stopped(error: ExecutionError, command: string): CapabilityResult<RunCLICommandOutput> {
    const { code, stdout = "", stderr = "" } = error;

    if (typeof code === "number") return this.finished(code, stdout, stderr);

    if (code === "ENOENT") return this.finished(127, stdout, `${command}: command not found`);

    if (code === "EACCES") return this.finished(126, stdout, `${command}: permission denied`);

    if (code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
      return this.finished(1, stdout, `${stderr}\nStopped: too much output.`);
    }

    if (code) return failure("COMMAND_FAILED", error.message);

    return error.killed
      ? this.finished(124, stdout, `${stderr}\nStopped after ${this.timeoutMs / 1_000} seconds.`)
      : this.finished(1, stdout, `${stderr}\nStopped by ${error.signal}.`);
  }

  private finished(exitCode: number, stdout: string, stderr: string): CapabilityResult<RunCLICommandOutput> {
    return {
      success: true,
      data: {
        exitCode,
        stdout: truncateOutput(stdout.trim(), this.maxOutputBytes),
        stderr: truncateOutput(stderr.trim(), this.maxOutputBytes),
      },
    };
  }
}

interface ParsedCommand {
  command: string;
  args: readonly string[];
}

/** What execFile rejects with. `code` is the exit code, a Node error such as ENOENT, or null after a signal. */
interface ExecutionError extends Error {
  code?: number | string | null;
  killed?: boolean;
  signal?: string | null;
  stdout?: string;
  stderr?: string;
}

const MODE_DESCRIPTIONS: Record<CLIMode, string> = {
  full: "Runs any command on the PLAIOS server (Linux), as the server's user: inspect or manage files, disks, hardware, processes, services, Docker, packages, logs and network. Use bash -lc for pipes. Commands that only read start at once; for the others PLAIOS shows the owner the exact command to allow, so call the tool instead of asking first.",
  "read-only": "Runs read-only inspection commands on the PLAIOS server (Linux) on any path: files, disks, hardware, processes, services, Docker, logs and network. Commands that change things are refused.",
  allowlist: manifest.description,
};

// The model sees what this mode accepts; execute() still enforces it.
function manifestFor(mode: CLIMode, commands: readonly string[], timeoutMs: number): CapabilityManifest {
  const schema = manifest.inputSchema as { properties: Record<string, object> };
  return {
    ...manifest,
    description: MODE_DESCRIPTIONS[mode],
    execution: { ...manifest.execution, timeoutMs },
    tags: mode === "allowlist" ? manifest.tags : [...(manifest.tags ?? []), "server", "linux", "system", "docker", "disk", "hardware", "logs", "processes", "services"],
    inputSchema: {
      ...schema,
      properties: {
        ...schema.properties,
        command: {
          type: "string",
          description: mode === "full" ? "Executable name or path, e.g. df, docker, bash." : `Executable name. Allowed: ${commands.join(", ")}.`,
        },
      },
    },
  };
}

function parseMode(value: string | undefined): CLIMode {
  const mode = value?.trim() || "allowlist";
  if (mode !== "full" && mode !== "read-only" && mode !== "allowlist") throw new Error(`mode must be full, read-only or allowlist: "${mode}"`);
  return mode;
}

function normalizeAllowedCommands(value: readonly string[] | string | undefined): string[] {
  if (typeof value === "string") {
    return value.split(",").map((command) => command.trim()).filter(Boolean);
  }
  return [...(value ?? defaultAllowedCommands)];
}

const workspaceCommands = new Set(["ls", "find", "stat", "du"]);

function validateArguments(command: string, args: readonly string[]): string | undefined {
  if (workspaceCommands.has(command)) {
    const unsafePath = args.find((argument) => isUnsafeWorkspacePath(argument));
    if (unsafePath) return `Path outside the PLAIOS workspace is not allowed: "${unsafePath}"`;
    // A files0-from list echoes each unreadable "name" back, which would leak any file's contents (.env included).
    if (args.some((argument) => /^-?-files0-from/.test(argument))) return "files0-from is not allowed";
  }
  if (command === "find") {
    if (args.some((argument) => argument === "-L" || argument === "-H")) {
      return "Following symbolic links is not allowed";
    }
    const unsafeAction = args.find((argument) => unsafeFindActions.has(argument.toLowerCase()));
    if (unsafeAction) return `find action "${unsafeAction}" is not allowed`;
  }
  if (command === "ps" && !listsProcesses(args)) {
    return "ps options that can show the environment of a process are not allowed";
  }
  if (command === "date" && args.some((argument) =>
    argument === "-s" || argument.startsWith("--set") || argument === "-f" || argument.startsWith("--file"),
  )) return "date file and clock mutation options are not allowed";
  return undefined;
}

function isUnsafeWorkspacePath(argument: string): boolean {
  // Options can carry paths too, e.g. du --files0-from=/etc/shadow.
  if (argument.startsWith("-")) {
    const separator = argument.indexOf("=");
    if (separator === -1) return false;
    argument = argument.slice(separator + 1);
  }
  if (argument.startsWith("/")) return true;
  return argument.split(/[\\/]/).includes("..");
}

function safeEnvironment(environment: Environment): NodeJS.ProcessEnv {
  const values = environment.getAll();
  const allowed = ["PATH", "LANG", "LC_ALL", "LC_CTYPE", "TERM", "TZ", "HOME", "USER", "LOGNAME", "SHELL", "XDG_RUNTIME_DIR"];
  const result: NodeJS.ProcessEnv = { PATH: values.PATH ?? "/usr/local/bin:/usr/bin:/bin" };
  for (const key of allowed) if (values[key] !== undefined) result[key] = values[key];
  return result;
}

function truncateOutput(value: string, maximum: number): string {
  if (Buffer.byteLength(value, "utf8") <= maximum) return value;
  return `${Buffer.from(value).subarray(0, maximum).toString("utf8")}\n… output truncated …`;
}

function failure(code: string, message: string): CapabilityResult<never> {
  return { success: false, error: { code, message, retryable: false } };
}
