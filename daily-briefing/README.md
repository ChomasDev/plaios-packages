# Daily Briefing

`@plaios/daily-briefing` 0.1.2 turns selected Main summaries into a private, prioritized update. Its input, agent tool, Main summary and React page share one instance. Briefings are composed locally without a model.

## Enable the plugin

Set `AGENT_OS_USER_ID` in the host and enable a scoped database. The host supplies a `MainDirectory` for the owner, excluding the calling component.

```yaml
- package: "@plaios/daily-briefing"
  version: 0.1.2
  interface: daily-briefing.input
  instanceId: input:daily-briefing
```

The host creates `DailyBriefingAdapter({ database, main, ownerId?, events? })`. The event bus is optional. When the owner is missing, generation, settings and scheduled delivery are unavailable. The input follows the host lifecycle. `start(listener)` remains pending until `stop()` or `close()`.

## Read a briefing

Open **Daily Briefing** and choose **Genera ora**, or ask “Quali sono le priorità di oggi?”. The tool `read_daily_briefing` (`daily-briefing.read`) accepts only `{}`. A manual read saves the latest private briefing and returns it to the owner. It never calls the notification listener.

Main receives only the schedule status and counts from the saved snapshot. Its read path never calls the directory, which prevents recursion. Attention and urgent items come first, followed by work in progress and ordinary updates. Idle sources without alerts are omitted. Each briefing contains up to 12 sources with four concise details each.

## Choose sources and delivery

1. Select all current and future sources or choose individual ones, then save. Changing the selection clears the previous snapshot. With no selected sources the briefing is empty.
2. To enable automatic checks, choose a local time and an IANA time zone, then enable the daily schedule. It starts disabled, with 08:00 UTC shown as the initial time.
3. For optional notifications, enable the notification checkbox and enter a configured output channel that only the owner can read. A blank channel keeps automatic briefings local. The host controls the actual recipient and transport.

The input checks at startup and once per minute. If today's scheduled time has passed it can catch up that day. A skipped daylight-saving time runs at the first check after the gap. A repeated hour or a restart cannot trigger a second delivery for the same local date.

Every scheduled check compares the selected highlights with the latest saved briefing, including manual reads. Empty or unchanged highlights do not trigger a notification. A changed briefing with an explicit channel is handed to the listener as plain text of up to 3,500 characters, with the owner's `userId` and metadata `proactive: true`, `notificationOnly: true` and `preferredOutputChannel`. The host must honor the notification-only path and route it directly to the configured private output.

SQLite records a delivery reservation before handoff. If the process stops mid-delivery or the listener fails, the plugin avoids an automatic duplicate. The dashboard reports unconfirmed or failed delivery. **Genera ora** remains available for a local read.

## Privacy and API

The owner-only bridge `microfrontendData()` exposes source names and IDs, the current snapshot and `actions.generate()`, `actions.refresh()` and `actions.save(settings)`. Settings contain `enabled`, `time` (HH:mm), `timezone`, `preferredOutputChannel` (string or null) and `sources` (null for all, an array of up to 64 instance IDs for a selection). The React entry is `@plaios/daily-briefing/web/input`.

The database holds one snapshot per owner and up to seven recent delivery reservations. Owner keys are hashed. Guest, anonymous and cross-owner tool calls are rejected. The plugin reads only Main summaries and drops undeclared fields. Source titles and details can contain personal information. Keep the host, database and output private and select only trusted sources.

## Verify

Run `pnpm --filter @plaios/daily-briefing test` from the workspace root. Tests use synthetic Main summaries, a simulated clock, local SQLite and in-process listeners. They never contact an output service.
