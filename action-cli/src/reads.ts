import { realpathSync } from "node:fs";
import { resolve } from "node:path";

/** How a command may be used and still only read. Whatever is not listed here counts as a change. */
interface ReadRule {
  /** Accepted options, matched whole. Long options must be exact: getopt also takes their abbreviations. */
  options?: RegExp;
  /** Accepted arguments that are not options. Any, when missing. */
  operands?: RegExp;
  /** The operands name files whose contents are printed. */
  opensFiles?: boolean;
  /** Everything else that has to hold. */
  check?(args: readonly string[]): boolean;
}

const NOTHING = /^$/;
const ANY: ReadRule = { options: /^-/ };
const FIND_ACTIONS = /^-(?:delete|exec|execdir|ok|okdir|fls|fprint0?|fprintf|files0-from)$/i;
/** ps, option by option. The last letter of a group can take the next argument as its value. */
const PS_UNIX = /^-(?:[eAadfFlLjTHyMcmwN]*(?<value>[oOpuUCGgst])?|aux)$/;
const PS_BSD = /^[acfghjlnrsuvwxST]*(?<value>[oOpUtk])?$/;
const PS_LONG = /^--(?:forest|deselect|headers?|no-headers?|(?:sort|format|pid|ppid|user|group|cols|width)=.*)$/;
const PIDS = /^\d+(?:,\d+)*$/;

const rules: Record<string, ReadRule> = {
  echo: ANY,
  pwd: ANY,
  ls: ANY,
  stat: ANY,
  whoami: ANY,
  id: ANY,
  df: ANY,
  free: ANY,
  uname: ANY,
  uptime: ANY,
  nproc: ANY,
  which: ANY,
  whereis: ANY,
  lscpu: ANY,
  lsmod: ANY,
  "dpkg-query": ANY,
  du: { options: /^(?:-[abchkmsxS0LPHD]+|-d\d*|--(?:max-depth|threshold|exclude|block-size)=.*|--(?:all|apparent-size|bytes|total|human-readable|summarize|si|one-file-system|time))$/ },
  find: { options: /^-/, check: (args) => !args.some((argument) => FIND_ACTIONS.test(argument)) },
  date: {
    options: /^(?:-[uR]+|-I\w*|-[dr]|--(?:utc|rfc-email|iso-8601(?:=\w+)?)|--(?:date|reference)=.*)$/,
    // A bare time sets the clock.
    check: (args) => args.every((argument, index) => /^[-+]/.test(argument) || /^-[dr]$/.test(args[index - 1] ?? "")),
  },
  hostname: { options: /^-[fiIsdA]$/, operands: NOTHING },
  lsblk: { options: /^(?:-[abdfilmnpstJOPS]+|-o|--(?:all|json|fs|bytes|output=.*))$/ },
  lsusb: { options: /^-[vt]+$/, operands: NOTHING },
  lspci: { options: /^-[vkntmDb]+$/, operands: NOTHING },
  findmnt: { options: /^(?:-[abcDflnrJtoT]+|--(?:json|raw|list|df))$/ },
  sensors: { options: /^-[AujfT]+$/ },
  ps: { options: /^-/, check: listsProcesses },
  top: { options: /^-(?:b|bn?\d*|n\d*|o|w\d*|H|c|i|u)$/, check: (args) => args.some((argument) => argument.startsWith("-b")) },
  ss: { options: /^-[tulnpaeimsrHO46xwo]+$/ },
  ip: {
    options: /^-(?:br|brief|j|json|p|pretty|4|6|s|stats|d|details|o|oneline)$/,
    check(args) {
      const [object, verb = "show"] = args.filter((argument) => !argument.startsWith("-"));

      return /^(?:a|addr|address|l|link|r|route|n|neigh)$/.test(object ?? "") && /^(?:show|list|ls)$/.test(verb);
    },
  },
  systemctl: {
    options: /^(?:--(?:user|no-pager|all|failed|full|plain|no-legend|type=.*|state=.*|lines=\d+|output=[\w-]+)|-[alq]+|-[tno])$/,
    // "show" and "cat" also print the environment of a service, where keys often are.
    check: (args) => /^(?:status|list-units|list-unit-files|list-timers|is-active|is-enabled|is-failed)$/.test(firstOperand(args) ?? "status"),
  },
  journalctl: {
    options: /^(?:-[aeknqrxu]+|-[bnopSUtg]|-n\d+|--(?:user|no-pager|reverse|dmesg|quiet|utc|(?:unit|user-unit|lines|since|until|priority|output|grep|boot|identifier)=.*|unit|user-unit|lines|since|until|priority|output|grep|boot|identifier))$/,
  },
  docker: {
    options: /^(?:-[aqst]+|-n\d*|-f|--(?:all|quiet|size|no-trunc|no-stream|timestamps|tail|since|until|filter|format|(?:tail|since|until|filter|format)=.*))$/,
    // "inspect" and "top" can print the environment of a container.
    check: (args) => args[0] !== undefined && /^(?:ps|images|stats|logs|version|info|port)$/.test(args[0]),
  },
  cat: { options: /^(?:-[AbeEnstTv]+|--(?:number|show-all))$/, opensFiles: true },
  head: { options: /^(?:-[nc]?\d+|-[ncqv]|--(?:lines|bytes)=\d+)$/, opensFiles: true },
  tail: { options: /^(?:-[nc]?[+-]?\d+|-[ncqv]|--(?:lines|bytes)=[+-]?\d+)$/, opensFiles: true },
  wc: { options: /^(?:-[clmwL]+|--(?:lines|words|bytes|chars))$/, opensFiles: true },
  file: { options: /^-[biLhk]+$/ },
  // Without -r: a recursive search also opens the hidden files below a folder.
  grep: { options: /^(?:-[EFGPivwxcLlnoqsHhIaz]+|-[ABCm]\d*|-e|--(?:include|exclude|color|context|max-count)=.*)$/, opensFiles: true },
};

/** Commands that can be used only to read, for the settings page and the model. */
export const readingCommands = Object.keys(rules);

/** Where keys, sessions and private data usually are. Printing one of these files is never a plain read. On a Mac /private is a system folder. */
const HIDDEN = /(?:^|\/)\.(?!\.?(?:\/|$))/;
const PRIVATE = new RegExp([
  /^\/(?:proc|sys|dev)\//,
  /secret|token|credential|passw|shadow|(?<!^\/)private|cookie|\.local\.|id_(?:rsa|dsa|ecdsa|ed25519)/,
  /\.(?:env|pem|key|p12|pfx|kdbx|gpg|asc|ovpn|sqlite3?|db)(?:$|[-.])/,
  /(?:^|\/)(?:env|[\w.-]*config|[\w.-]*compose)(?:$|\.[^/]*$)/,
].map(({ source }) => source).join("|"), "i");

/** True only when the command, with exactly these arguments, reads and changes nothing. No doubt goes its way. */
export function onlyReads(command: string, args: readonly string[], cwd: string): boolean {
  const rule = Object.hasOwn(rules, command) ? rules[command] : undefined;

  if (!rule) return false;

  const options = args.filter((argument) => argument.startsWith("-") && argument !== "-");
  const operands = args.filter((argument) => !argument.startsWith("-"));

  if (options.some((option) => !rule.options?.test(option))) return false;

  if (rule.operands && operands.some((operand) => !rule.operands!.test(operand))) return false;

  if (rule.check && !rule.check(args)) return false;

  return !rule.opensFiles || !operands.some((operand) => isPrivate(operand, cwd));
}

function firstOperand(args: readonly string[]): string | undefined {
  return args.find((argument) => !argument.startsWith("-"));
}

/** Some forms of ps also print the environment of other processes, keys included: "e", "auxe", "-o environ". */
export function listsProcesses(args: readonly string[]): boolean {
  let isValue = false;

  for (const argument of args) {
    if (/environ/i.test(argument)) return false;

    if (isValue) {
      isValue = false;
      continue;
    }

    if (PIDS.test(argument) || PS_LONG.test(argument)) continue;

    const form = (argument.startsWith("-") ? PS_UNIX : PS_BSD).exec(argument);

    if (!form) return false;

    isValue = form.groups?.value !== undefined;
  }

  return true;
}

/** A link can have a harmless name, so what counts is also the file it leads to. */
function isPrivate(path: string, cwd: string): boolean {
  const full = resolve(cwd, path);
  let target = full;

  try {
    target = realpathSync(full);
  } catch {
    // Nothing there, or a word such as the pattern of grep.
  }

  return [path, full, target].some((name) => HIDDEN.test(name) || PRIVATE.test(name));
}
