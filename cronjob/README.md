# AgentOS Cron Scheduler

Persistent five-field cron schedules that enter AgentOS through the normal input pipeline. The same live adapter exposes the `cronjobs.manage` capability, so jobs created by an agent or the management surface are scheduled immediately and survive restarts.

Change a job from the **Automazioni** page or in chat. The `update` action replaces only the given fields, and a suspended job stays suspended.

Schedules use an IANA timezone and carry a preferred output channel. Six-field, second-level schedules are disabled by default to protect model and API budgets.

```yaml
- package: "@plaios/cronjob"
  version: 0.3.2
  interface: cronjob.input
  instanceId: input:cronjob
  config:
    defaultTimezone: Europe/Rome
    preferredOutputChannel: telegram
    maxJobs: 100
    allowSeconds: false
```
