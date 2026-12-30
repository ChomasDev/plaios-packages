# @plaios/creator-studio

Creator Studio keeps a private production notebook for each identified user. Start a series, collect sources, write a script, select an opening, and track the files and handoffs for each episode. Compare counts you enter after posting.

## Setup

Add **Creator Studio** in setup or include this entry in the host's component list alongside a database provider.

```yaml
- package: "@plaios/creator-studio"
  version: 0.1.3
  interface: creator-studio.action
  instanceId: action:creator-studio
```

The host instantiates `CreatorStudioCapability` with `database` and optional `ownerId`, `events` and `capabilityDiscovery`. Keep the instance ID stable to reuse its storage. The action works locally without an event bus or research plugin.

Chat records belong to the runtime's `userId` across sessions. Guests and unidentified users are denied. User IDs cannot be supplied in tool arguments. The trusted web dashboard uses the injected `ownerId` from `AGENT_OS_USER_ID`. Without it the dashboard returns no records or actions. Only map private chat identities to the same ID if you want to share a workspace. Protect access to the host, database and chat destinations.

## Working with an episode

- “Create an episode called Opening night in the go2match series.”
- “Save these two opening lines and the script, then select the second opening.”
- “Add storyboard.jpg and edit-v2.mp4 as asset references. I handed the video to the editor this morning.”
- “After 24 hours it had 1,000 views, 52 likes, 2 comments, 12 shares and 4 saves. Compare the 24-hour results in this series.”

The capability ID is `creator.studio` and the model function is `manage_creator_studio`. Pass `null` for unused fields in the strict model schema. Direct calls and the dashboard may omit unused fields.

| Action | Input and behavior |
| --- | --- |
| `list`, `show` | List episode summaries, optionally filtered by `series`. Use `episodeId` for full details. |
| `create`, `edit` | Create with `series` and `title`. Update by `episodeId`. Both accept `research`, `episodeScript` and up to 12 distinct `hooks`. Edits replace only supplied fields. |
| `select_hook` | Use `episodeId` and the exact saved `hook`. Replacing the list clears a selection missing from the new list. |
| `tools`, `research` | List relevant installed tools. Explicitly request a go2match research brief by `episodeId`. |
| `set_status` | Set `status` to `research`, `scripting`, `production` or `ready`. Ready requires a script and a selected hook. Removing either returns a ready draft to scripting. |
| `add_asset` | Save an `image` or `video` in `assetKind` with a filename, path or URL in `reference`. The plugin stores text and reads no files. |
| `record_delivery` | Append a manual `delivery` note or receipt to the given `assetId` in this episode. |
| `record_publication` | Record an existing HTTPS permalink in `reference`. This alone marks the episode published. It records the time of entry, makes no request and never publishes. |
| `record_results` | Append `metrics` with required `views` and optional `likes`, `comments`, `shares`, `saves`. Include `windowHours` when known. |
| `compare` | Give a `series` and optional `windowHours` to get entries, the gap in views between the top two comparable episodes, and a suggested next experiment. |

Every edit after creation needs `episodeId`. The saved `episodeScript` is returned as `episode.script`. Actions return one of `{ episode }`, `{ episodes }`, `{ tools }` or `{ comparison }`. Series matching ignores case and repeated spaces. Scripts support 30,000 characters, research notes 12,000, each hook 400 and asset references 2,048.

## Research and measurements

Only `research` calls an external capability. It looks up `tiktok.series` through discovery for the go2match series, using configured searches and a maximum of six videos. This can cost money. A configured owner restricts this call to their own episodes. A tool requiring host approval must be run separately through the host. Discovery of other tools only lists IDs. Creator Studio never invokes delivery, image generation or analytics tools.

The research request uses new call IDs and omits the user ID, session, conversation and draft. Stored briefs include the story beat, time and public TikTok references with source view counts where available. Research counts stay separate from episode results. When the tool is unavailable, enter notes manually.

Reported counts are non-negative integers. A report preserves the opening saved at publication or the currently selected hook if no publication was recorded. Editing a draft later leaves that attribution intact. Engagement is 100 × (likes + comments + shares + saves) ÷ views. The rate stays unknown with zero views or any missing count. Comparison uses the latest matching report per episode, preserving previous reports. A comparison without a common known time window shows the raw observations and withholds the view gap. Suggestions test a single variable and do not establish causality.

## Host API and events

The owner-bound `microfrontendData()` provides `episodes`, `tools`, `actions.apply(input)` and `actions.refresh()`. The web entry is `@plaios/creator-studio/web/action`. The read-only `mainSummary({ userId })` shows stages and recent titles without fetching research.

Only `list`, `show`, `compare` and `tools` are marked safe to repeat automatically. The host still controls which actions a mission may use.

For example, a mission can wait for `creator.results.recorded` from `action:creator-studio` with the exact episode ID. If the host allows `creator.studio:show`, a subsequent read can verify `episode.reports.length`. Use the actual instance ID as the source if you renamed it.

The optional scoped bus receives a user ID, episode ID as `correlationId`, and `data.status`. Event types are `creator.episode.created`, `creator.episode.updated`, `creator.research.saved`, `creator.hook.selected`, `creator.status.changed`, `creator.asset.added`, `creator.delivery.recorded`, `creator.publication.recorded` and `creator.results.recorded`. Events exclude drafts, URLs, filenames, receipts and metrics. Writes are serialized per user within one running instance. A failed event delivery does not undo a saved edit.

## Development

```sh
pnpm --filter @plaios/creator-studio typecheck
pnpm --filter @plaios/creator-studio test
```

Tests use SQLite, a local discovery stub and React server rendering. They use no network credentials.
