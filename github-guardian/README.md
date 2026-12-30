# @plaios/github-guardian

GitHub Guardian reads completed GitHub Actions runs for the configured PLAIOS owner. The page shows failing workflows first, links to the runs and keeps a history of failures and recoveries. For a failed run it prepares a read-only review draft that you can copy into T3 Code. It never submits that draft, starts an agent, changes a repository or reruns a job.

## Setup

Enable **GitHub Guardian** in setup or add the following component alongside a database provider in `plaios.yaml`. Keep the instance ID stable to retain the same storage namespace.

```yaml
- package: "@plaios/github-guardian"
  version: 0.1.3
  interface: github-guardian.input
  instanceId: input:github-guardian
  config:
    intervalMinutes: 0
```

Set `AGENT_OS_USER_ID` in the host. The runtime supplies `ownerId`, a scoped `database` and an optional `events` bus to `GitHubGuardian`. The capability rejects guests, missing identities and users other than the configured owner. The management bridge is for the host's trusted owner dashboard. Keep dashboard access private.

Public repositories work anonymously. For private repositories, supply a token with Actions read access through `GITHUB_TOKEN`. Avoid storing it in the component configuration. On a server where the GitHub CLI is already signed in, set `config.githubCli: true` instead: each check asks `gh auth token` for the login and nothing is copied. That login usually can do more than read Actions, and the plugin only ever sends `GET` requests for workflow runs. `GITHUB_TOKEN` wins when both are set. The plugin never includes the token in its bridge data, history, agent input or events.

## Using the page

1. Enter `owner/repository`. Optionally narrow the watch to a workflow filename such as `ci.yml` or its numeric ID and a branch such as `main`.
2. Choose **Segui repository**, then **Controlla ora**. Saving a watch makes no request.
3. Open **Modifica frequenza** to set a recurring check. Use 0 for manual only or 5–10080 minutes. Agent alerts are a separate opt-in.
4. **Aggiorna** reloads local state. **Rimuovi** deletes that watch and its history.

The default interval for new watches is 0. Change it with `GITHUB_GUARDIAN_INTERVAL_MINUTES` or `config.intervalMinutes`. Existing schedules are stored in the database. A manual check resets that watch's next due time. Periodic checks require a running input listener. The scheduler checks one due watch at a time, at most once every 30 seconds. Missed intervals do not cause catch-up requests.

The optional alert destination is `telegram` by default. Choose a private output with `GITHUB_GUARDIAN_OUTPUT_CHANNEL` or `config.outputChannel` before opting in. The listener receives an input marked `notificationOnly` with that preferred output.

## Capability and notifications

The input also registers `github.guardian` as `manage_github_guardian`. Pass null for unused model fields. For example, an owner can say “Segui la CI di acme/widget sul branch main” or “Controlla adesso la build e proponi una review in T3”.

```json
{
  "action": "add",
  "id": null,
  "repository": "acme/widget",
  "workflow": "ci.yml",
  "branch": "main",
  "intervalMinutes": 0,
  "notify": false
}
```

| Action | Inputs | Result |
| --- | --- | --- |
| `add` | `repository`, optional filters and schedule | Saved watch |
| `list` | None | Watch IDs, filters, timing and last errors |
| `show` | `id` | Last saved runs, changes and an optional review draft |
| `check` | `id` | Updated watch, current changes and an optional review draft |
| `schedule` | `id`, `intervalMinutes`, `notify` | Updated watch |
| `remove` | `id` | Deletes the watch |

The bridge exposes `actions.add(options)`, `check(id)`, `schedule(id, intervalMinutes, notify)`, `remove(id)` and `refresh()`. Each returns the current snapshot. Main reads saved state only. The home shows one line per watch: a broken workflow first, otherwise the last run.

On a transition the optional event bus receives `github.changed` with `userId`, the watch ID as `correlationId` and `{ watchId, failures, recoveries }`. Only scheduled changes with `notify` enabled can invoke the input listener, at most once per 15 minutes across this instance. Notifications contain counts and an opaque watch ID. Workflow names, branches, URLs and logs never become instructions. Delivery is best effort after persistence. Unchanged checks do not invoke the agent.

## Limits

- Up to 10 watches. Each check issues one GET to `https://api.github.com/repos/…/actions/…/runs` with a 10-second timeout, a 2 MiB response limit and redirects disabled. A stored ETag permits 304 responses. GitHub quota resets and retry delays pause the watches together, including after a restart.
- Each check reads the latest 30 completed runs. The first observation for each workflow, source repository and branch establishes a baseline. An initial failure is reported once. Later checks compare new runs and rerun attempts in order. Only success following a failure counts as recovery. Skipped, cancelled, repeated and stale results create no changes. Runs outside the latest page can be missed. Filter busy repositories by workflow and branch.
- The database keeps up to 60 workflow and branch states and 30 transitions per watch. Concurrent mutations are rejected with `BUSY`. Run one live instance per namespace.

## Local verification

```sh
pnpm --filter @plaios/github-guardian typecheck
pnpm --filter @plaios/github-guardian test
```

Tests use injected responses, synthetic events and SQLite. They require no credentials or network.
