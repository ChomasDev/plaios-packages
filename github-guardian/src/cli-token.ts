import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Environment } from "@plaios/core/domain";

import { GitHubError } from "./github.js";

const TIMEOUT_MS = 5_000;

/** The login the owner already gave to the GitHub CLI on this machine. Read at each check, never stored. */
export async function cliToken(host?: Pick<Environment, "get">): Promise<string> {
  try {
    const { stdout } = await promisify(execFile)("gh", ["auth", "token", "--hostname", "github.com"], {
      env: { PATH: host?.get("PATH"), HOME: host?.get("HOME") },
      timeout: TIMEOUT_MS,
    });
    const token = stdout.trim();
    if (/^[!-~]{1,2048}$/.test(token)) return token;
  } catch {
    // The reason can carry the token or a private path.
  }

  throw new GitHubError("GITHUB_ACCESS_DENIED", "Sign in to the GitHub CLI on this server, or set GITHUB_TOKEN.");
}
