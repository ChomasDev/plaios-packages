# plaios-packages

Packages for [PLAIOS](https://github.com/ChomasDev/plaios). A runtime plugin declares its roles in `agent-os.package.yaml`. The CLI and shared libraries are ordinary npm packages with no runtime component.

This repo is not built on its own. It is mounted as the `packages/` submodule of **plaios**, which provides `@plaios/core`, `@plaios/microfrontend` and the pnpm workspace every package here depends on (`workspace:*`).

```bash
git clone --recursive https://github.com/ChomasDev/plaios.git
cd plaios && pnpm install && pnpm build
```

See the [plaios README](https://github.com/ChomasDev/plaios#readme) for the full run tutorial.

## Runtime plugins

| Package | What it does |
| --- | --- |
| [`@plaios/action-cli`](action-cli) | Allowlisted, shell-free CLI inspection capability for PLAIOS |
| [`@plaios/action-gods-eye-view`](action-gods-eye-view) | A native Mapbox 3D globe for PLAIOS with AI control and progressive geospatial layers |
| [`@plaios/action-home-assistant`](action-home-assistant) | Dynamic Home Assistant controls and agent capability for PLAIOS |
| [`@plaios/action-lists`](action-lists) | Personal shopping lists, to-dos and ideas saved across conversations |
| [`@plaios/action-memory-retrieval`](action-memory-retrieval) | Focused graph-memory retrieval action for PLAIOS |
| [`@plaios/action-perplexity-search`](action-perplexity-search) | Live Perplexity web-search action for PLAIOS |
| [`@plaios/action-ssh`](action-ssh) | SSH remote control for paired Macs and Linux computers, with TypeSafe Jev natural-language routing |
| [`@plaios/action-t3code`](action-t3code) | T3 Code project, thread and review tools for the authorized account, and a work diary kept from its chats |
| [`@plaios/action-telegram-media`](action-telegram-media) | Requested files, photos and video in the owner’s private Telegram chat |
| [`@plaios/action-tiktok-series`](action-tiktok-series) | Daily TikTok trend research (Apify) and series brief for go2match episodes |
| [`@plaios/agent-budget`](agent-budget) | Monitor local usage, latency and estimated costs using configured rates |
| [`@plaios/agent-loop`](agent-loop) | Default model and capability execution loop for PLAIOS |
| [`@plaios/approval-center`](approval-center) | Review, deny or allow one exact action before its deadline |
| [`@plaios/claude-code`](claude-code) | Claude Code provider with tool calls, usage accounting and local session support |
| [`@plaios/codex`](codex) | Codex AI provider and management surface for PLAIOS |
| [`@plaios/creator-studio`](creator-studio) | Prepare series, episodes and drafts with optional tool integrations |
| [`@plaios/cronjob`](cronjob) | Persistent cron input and schedule-management capability for PLAIOS |
| [`@plaios/daily-briefing`](daily-briefing) | Private, scheduled or on-demand briefings from Main summaries |
| [`@plaios/desktop`](desktop) | macOS app input and output (voice and text) plus a `control_mac` tool for shell, AppleScript and computer use |
| [`@plaios/discovery-memory`](discovery-memory) | In-memory capability discovery and registry for PLAIOS |
| [`@plaios/email`](email) | Email input with account and message management |
| [`@plaios/env-node`](env-node) | Process, dotenv, map, and composite environment adapters for PLAIOS |
| [`@plaios/events-local`](events-local) | Scoped, in-process event bus with bounded queues and operational counters |
| [`@plaios/github-guardian`](github-guardian) | Monitor GitHub Actions failures and recoveries with read access |
| [`@plaios/jev-orchestrator`](jev-orchestrator) | TypeSafe Jev orchestrator that can send natural-language commands directly to capabilities |
| [`@plaios/memory-graph`](memory-graph) | Weighted, decaying, vector-ranked graph memory capability for PLAIOS |
| [`@plaios/missions`](missions) | Mission Control, verified steps, dependencies and durable checkpoints |
| [`@plaios/night-reflection`](night-reflection) | Review evidence before adding a lasting memory |
| [`@plaios/openrouter-api`](openrouter-api) | Authenticated OpenAI-compatible requests and responses with server-defined identity |
| [`@plaios/orchestrator-default`](orchestrator-default) | Model-backed capability and output router for PLAIOS |
| [`@plaios/output-video`](output-video) | Route an approved card to one paired screen and wait for its receipt |
| [`@plaios/pattern-predictor`](pattern-predictor) | Detect usage patterns and offer suggestions in Canvas |
| [`@plaios/personal-crm`](personal-crm) | Owner-only contacts, interactions and follow-up reminders |
| [`@plaios/project-brain`](project-brain) | Project context, topic history and conditional reminders |
| [`@plaios/research-watch`](research-watch) | Track changes in research results through a catalog search tool |
| [`@plaios/skill-learning`](skill-learning) | Propose, review, version, rate and roll back learned procedures |
| [`@plaios/sqlite`](sqlite) | Capability-scoped SQLite database and management console for PLAIOS |
| [`@plaios/system1-jev`](system1-jev) | TypeSafe Jev System 1 for PLAIOS |
| [`@plaios/telegram`](telegram) | Queue and group messages, stream replies in short bubbles and share progress |
| [`@plaios/voice-echo`](voice-echo) | Wyoming audio input and output, owner and guest policy, and shared TV routing |
| [`@plaios/voice-live`](voice-live) | Owner-scoped WebRTC live voice with approvals and selectable display profiles |
| [`@plaios/whatsapp`](whatsapp) | Linked input, replies and optional owner-only sending on one session, with restricted guest conversations |

## CLI and shared libraries

| Package | What it does |
| --- | --- |
| [`plaios`](cli) | PLAIOS command line entrypoint |
| [`@plaios/remote-client`](remote-client) | Shared client implementing the domain remote execution contract |
| [`@plaios/systems`](systems) | Shared System 1 / System 2 helpers for PLAIOS plugins: question builders, System 2 ask, remembered protocols |
| [`@plaios/voice-profile`](voice-profile) | Shared voice profiles and session settings for voice adapters |

## Adding a package

From the parent workspace, run `pnpm plaios create action weather --yes`. Follow `developer-guide/guide/00-generator.md` before writing an implementation. Use the contracts in `@plaios/core/domain` and declare only required and optional services in the manifest. Each plugin owns its code and page. The host supplies catalog, storage and event views. Use `pnpm lint`, `pnpm typecheck`, `pnpm build` and `pnpm test`. Review the packed contents and stage locally before any distribution.

See [graph compatibility](memory-graph/COMPATIBILITY.md) before upgrading an existing deployment.

## Notes

- `action-gods-eye-view/vendor/gods-eye-view` vendors [bilawalsidhu/gods-eye-view](https://github.com/bilawalsidhu/gods-eye-view) (MIT). Its `private/` build output and `docs/media/` GIFs are not committed.
