import type { Change, RepositoryWatch, WorkflowRun } from "./manifest.js";

const pageSize = 30;
const maxBytes = 2 * 1024 * 1024;
const requestTimeout = 10_000;
const minute = 60_000;

export class GitHubError extends Error {
  constructor(readonly code: string, message: string, readonly retryAt = 0) {
    super(message);
  }
}

export function target(input: {
  repository?: unknown;
  workflow?: unknown;
  branch?: unknown;
}) {
  const repository = typeof input.repository === "string" ? input.repository.trim().toLowerCase() : "";
  const workflow = input.workflow ?? null;
  const branch = input.branch ?? null;
  const path = /^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?\/[a-z0-9_.-]{1,100}$/;

  if (!path.test(repository) || /\/\.{1,2}$/.test(repository)) {
    throw new GitHubError("VALIDATION_ERROR", "Enter a repository as owner/name.");
  }

  if (workflow !== null && (typeof workflow !== "string" ||
    !/^(?:[1-9]\d{0,18}|[a-zA-Z0-9_.-]{1,100}\.ya?ml)$/.test(workflow))) {
    throw new GitHubError("VALIDATION_ERROR", "Use a workflow filename such as ci.yml or a numeric ID.");
  }

  if (branch !== null && (typeof branch !== "string" ||
    !/^[a-zA-Z0-9_][a-zA-Z0-9_./-]{0,199}$/.test(branch) || /\.\.|\/\/|[/.]$/.test(branch))) {
    throw new GitHubError("VALIDATION_ERROR", "Enter a branch such as main or feature/login.");
  }

  return { repository, workflow, branch };
}

function endpoint(watch: RepositoryWatch) {
  const { repository, workflow, branch } = target(watch);
  const filter = workflow ? `workflows/${workflow}/` : "";
  const url = new URL(`https://api.github.com/repos/${repository}/actions/${filter}runs`);
  url.searchParams.set("status", "completed");
  url.searchParams.set("per_page", String(pageSize));

  if (branch) url.searchParams.set("branch", branch);

  return url;
}

function cooldown({ headers, status }: Response): number {
  const retry = headers.get("retry-after");
  const exhausted = headers.get("x-ratelimit-remaining") === "0";

  if (!retry && !exhausted && status !== 429) return 0;

  const now = Date.now();
  const reset = exhausted || status === 429 ? Number(headers.get("x-ratelimit-reset")) * 1_000 : 0;
  const retryAt = retry && /^\d+$/.test(retry)
    ? now + Number(retry) * 1_000
    : Date.parse(retry ?? "");
  const until = Math.max(reset || 0, retryAt || 0);

  return until > now && until <= 8.64e15 ? until : now + minute;
}

function invalidResponse(): never {
  throw new GitHubError("GITHUB_INVALID_RESPONSE", "GitHub returned an unreadable Actions response.");
}

function positive(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function isTimestamp(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(value);
}

function run(value: unknown): WorkflowRun | undefined {
  if (!value || typeof value !== "object") invalidResponse();

  const data = value as Record<string, unknown>;
  const conclusion = data.conclusion;

  if (typeof data.status !== "string") invalidResponse();

  if (data.status !== "completed") return;

  if (conclusion !== "success" && conclusion !== "failure" && conclusion !== "timed_out" &&
      conclusion !== "startup_failure" && conclusion !== "action_required") return;

  if (!positive(data.id) || !positive(data.workflow_id) || !positive(data.run_attempt ?? 1)) {
    invalidResponse();
  }

  const branch = data.head_branch ?? "";
  if (typeof branch !== "string" || branch.length > 255 || /[\p{Cc}\p{Cf}]/u.test(branch)) {
    invalidResponse();
  }

  const head = data.head_repository;
  const headRepositoryId = head && typeof head === "object" && "id" in head ? head.id : null;
  if (headRepositoryId !== null && !positive(headRepositoryId)) invalidResponse();

  const name = typeof data.name === "string"
    ? data.name.replace(/[\p{Cc}\p{Cf}]/gu, "").slice(0, 100).trim()
    : "";

  return {
    id: data.id,
    attempt: Number(data.run_attempt ?? 1),
    workflowId: data.workflow_id,
    headRepositoryId,
    name: name || `Workflow ${data.workflow_id}`,
    branch,
    conclusion,
    ...(isTimestamp(data.updated_at) ? { at: data.updated_at } : {}),
  };
}

async function parseRuns(response: Response) {
  if (!response.body || Number(response.headers.get("content-length")) > maxBytes) {
    await response.body?.cancel();
    invalidResponse();
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let json = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    bytes += value.byteLength;
    if (bytes > maxBytes) {
      await reader.cancel();
      invalidResponse();
    }

    json += decoder.decode(value, { stream: true });
  }

  const payload = JSON.parse(json + decoder.decode());
  if (!Array.isArray(payload?.workflow_runs)) invalidResponse();

  const runs: WorkflowRun[] = [];
  for (const raw of payload.workflow_runs.slice(0, pageSize)) {
    const item = run(raw);
    if (item) runs.push(item);
  }

  return runs;
}

export async function fetchRuns(
  watch: RepositoryWatch & { etag: string | null },
  request: typeof fetch,
  token: string | undefined,
  signal: AbortSignal,
) {
  const headers = new Headers({
    Accept: "application/vnd.github+json",
    "User-Agent": "PLAIOS-GitHub-Guardian",
  });
  if (token) headers.set("Authorization", `Bearer ${token}`);

  if (watch.etag) headers.set("If-None-Match", watch.etag);

  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), requestTimeout);
  const combined = AbortSignal.any([signal, timeout.signal]);
  const cancelled = new Promise<never>((_, reject) => {
    combined.onabort = () => reject(combined.reason);
  });
  let retryAt = 0;

  try {
    const pending = request(endpoint(watch), {
      method: "GET",
      redirect: "error",
      headers,
      signal: combined,
    });
    const response = await Promise.race([pending, cancelled]);
    retryAt = cooldown(response);

    if (response.status === 304 && watch.etag) {
      return { runs: [], etag: watch.etag, retryAt };
    }

    if (!response.ok) {
      await Promise.race([response.body?.cancel(), cancelled]);

      if (retryAt) {
        throw new GitHubError("GITHUB_RATE_LIMITED", "GitHub requested a pause before the next check.", retryAt);
      }

      if ([401, 403, 404].includes(response.status)) {
        throw new GitHubError("GITHUB_ACCESS_DENIED", "Verify the repository, workflow and GitHub Actions read access.");
      }

      throw new GitHubError("GITHUB_UNAVAILABLE", "GitHub could not complete the check.");
    }

    const runs = await Promise.race([parseRuns(response), cancelled]);
    const tag = response.headers.get("etag");
    const etag = tag && /^(?:W\/)?"[!#-~]{1,200}"$/.test(tag) ? tag : null;

    return { runs, etag, retryAt };
  } catch (error) {
    if (signal.aborted) throw new GitHubError("ABORTED", "Check cancelled.");

    if (timeout.signal.aborted) {
      throw new GitHubError("GITHUB_TIMEOUT", "GitHub did not respond within 10 seconds.", retryAt);
    }

    if (error instanceof GitHubError) {
      throw new GitHubError(error.code, error.message, retryAt);
    }

    if (error instanceof SyntaxError) {
      throw new GitHubError("GITHUB_INVALID_RESPONSE", "GitHub returned an unreadable Actions response.", retryAt);
    }

    throw new GitHubError("GITHUB_UNAVAILABLE", "Could not reach GitHub. Try again later.", retryAt);
  } finally {
    clearTimeout(timer);
    combined.onabort = null;
  }
}

function newestFirst(left: WorkflowRun, right: WorkflowRun) {
  return right.id - left.id || right.attempt - left.attempt;
}

function series(run: WorkflowRun) {
  return `${run.workflowId}:${run.headRepositoryId}:${run.branch}`;
}

export function compareRuns(previous: WorkflowRun[], incoming: WorkflowRun[], at: number) {
  const saved = new Map(previous.map((run) => [series(run), run]));
  const timeline = incoming.sort(newestFirst).reverse();
  const latest = new Map(timeline.map((run) => [series(run), run]));
  const changes: Change[] = [];

  for (const next of timeline) {
    const key = series(next);
    const current = saved.get(key);

    // Establish a baseline once. Later pages can contain both a failure and its recovery.
    if (!current && latest.get(key) !== next) continue;

    if (current && newestFirst(current, next) <= 0) continue;

    const failed = next.conclusion !== "success";
    const wasFailed = current != null && current.conclusion !== "success";

    if (failed !== wasFailed) changes.push({ at, kind: failed ? "failure" : "recovery", run: next });

    saved.set(key, next);
  }

  const runs = [...saved.values()].sort(newestFirst).slice(0, 2 * pageSize);

  return { runs, changes: changes.reverse() };
}
