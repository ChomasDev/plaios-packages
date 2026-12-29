# @plaios/research-watch

Research Watch saves recent sources for topics you choose. Its reading list includes titles, links, short excerpts and publication or discovery dates. It searches through the installed `web.search` capability and never fetches result pages itself.

## Setup

Enable **Research Watch** or add this component to `plaios.yaml` alongside a database, discovery and a configured `web.search` provider. Keep the instance ID stable to retain existing topics.

```yaml
- package: "@plaios/research-watch"
  version: 0.1.1
  interface: research-watch.input
  instanceId: input:research-watch
  config:
    intervalMinutes: 0
```

Set `AGENT_OS_USER_ID` in the host. The runtime supplies `ownerId`, a scoped `database`, `capabilityDiscovery` and an optional `events` bus to `ResearchWatch`. Only the configured, identified, non-guest owner can use the capability. The management bridge runs as that owner on the trusted host dashboard. Keep access private.

## Using the page

1. Enter a short topic such as “solar storage” and choose **Segui argomento**. Saving a topic makes no search.
2. Select the topic and choose **Cerca ora**. The plugin sends the topic to the configured search service. Its usage charges and retention rules may apply. Leave secrets out of topics.
3. Use **Modifica frequenza** for recurring searches. Select 0 to pause or 30–10080 minutes. Enable agent alerts separately if wanted.
4. **Aggiorna** reloads saved data without a search. **Rimuovi** deletes the topic, saved sources and duplicate history in this plugin.

The default interval for new topics is 0. Configure it through `RESEARCH_WATCH_INTERVAL_MINUTES` or `config.intervalMinutes`. Changes to this default leave existing schedules intact. Manual searches reset the topic's next due time. A running input listener checks at most one due topic every 30 seconds and skips missed intervals.

The optional alert destination is `telegram` by default. Choose a private output with `RESEARCH_WATCH_OUTPUT_CHANNEL` or `config.outputChannel` before opting in. The listener receives an input marked `notificationOnly` with that preferred output.

## Capability and notifications

The input registers `research.watch` as `manage_research_watch`. Set unused model fields to null. For example, “Segui le novità sulle batterie al sodio” saves a topic. “Cerca nuove fonti sul tema e mostrami i link” checks the saved topic.

```json
{
  "action": "add",
  "id": null,
  "topic": "batterie al sodio",
  "intervalMinutes": 0,
  "notify": false
}
```

| Action | Inputs | Result |
| --- | --- | --- |
| `add` | `topic`, optional schedule | Saved topic |
| `list` | None | Topic IDs, timing and last errors |
| `show` | `id` | Saved sources without a new search |
| `check` | `id` | Updated topic and `newSources` from this search |
| `schedule` | `id`, `intervalMinutes`, `notify` | Updated topic |
| `remove` | `id` | Deletes the topic |

The bridge exposes `actions.add(options)`, `check(id)`, `schedule(id, intervalMinutes, notify)`, `remove(id)` and `refresh()`. Each returns the current snapshot. Main reads local counts and topic status without searching.

The optional event bus receives `research.changed` with `userId`, the watch ID as `correlationId` and `{ watchId, newSources }`, where `newSources` is a count. Only scheduled discoveries with `notify` enabled can invoke the listener, at most once per 30 minutes per instance. These alerts contain counts and an opaque topic ID. They never carry page text, links or search queries. Delivery is best effort after persistence. An unchanged search does not invoke the agent.

## Search policy and limits

- Up to 10 topics with 160 characters each. Each check asks discovery specifically for `web.search`. If it is unavailable or requires an approval, the check stops. Provider errors leave saved sources intact. A 30-second timeout cancels the local wait. A provider that ignores cancellation can still finish its own request.
- Searches request up to eight results from the past week. The local filter matches at least 60% of the topic's distinct keywords against titles and excerpts after removing common English and Italian words. It can miss synonyms. Undated results rely on provider recency. Verify claims against the cited source.
- The plugin accepts HTTPS source links, drops fragments and common tracking parameters, and suppresses repeated URLs or normalized titles per topic. It retains 30 citations and 512 recent fingerprints (up to 256 URL and title pairs). Older sources can reappear when fingerprints expire. Links open only on user action. Titles and excerpts are untrusted plain text.
- Concurrent mutations are rejected with `BUSY`. Run one live instance per database namespace.

## Local verification

```sh
pnpm --filter @plaios/research-watch typecheck
pnpm --filter @plaios/research-watch test
```

The tests use a synthetic discovery provider, local event collectors and SQLite. No search credentials, network or delivery channel are used.
