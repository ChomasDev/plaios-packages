import type { Environment } from "@plaios/core/domain";

const platformKeys = [
  "HOME", "PATH", "TMPDIR", "USER", "SHELL", "LANG",
  "USERPROFILE", "SYSTEMROOT", "TEMP", "TMP",
] as const;

/** Both SDKs inherit the host environment when their env option is omitted. */
export function cliEnvironment(
  profile: "CODEX_HOME" | "CLAUDE_CONFIG_DIR",
  source?: Environment,
): Record<string, string> {
  if (profile !== "CODEX_HOME" && profile !== "CLAUDE_CONFIG_DIR") {
    throw new TypeError("Unsupported CLI profile");
  }

  const result: Record<string, string> = {};
  if (!source) return result;

  for (const key of [...platformKeys, profile]) {
    const value = source.get(key);
    if (typeof value !== "string" || !value.trim() || value.includes("\0")) continue;

    result[key] = value;
  }

  return result;
}
