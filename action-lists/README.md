# @plaios/action-lists

Keep personal shopping lists, to-dos and ideas in PLAIOS. The agent can handle several items in a single turn. The lists survive a new Telegram conversation and a host restart when the database is persistent.

## Try it in Telegram

- “Aggiungi pane, latte e mele alla lista della spesa.”
- “Ho già preso il latte e le mele, spuntali.”
- “Cosa mi manca da comprare?” The only open item is now pane.
- “Rimetti il latte in lista.” The open items are now pane and latte.
- “Aggiungi testare il bot e scrivere la guida alla lista Progetto.”
- “Quali liste ho?” The agent can show both list names and their counts.

## Install

Use the **Personal lists** tool in setup or install `@plaios/action-lists` from the Store once it is available in your registry. To pin it manually, add this entry under `components` in `plaios.yaml` alongside a database provider such as `@plaios/sqlite`.

```yaml
- package: "@plaios/action-lists"
  version: 0.2.1
  interface: lists.action
  instanceId: action:lists
  config:
    maxLists: 30
    maxItemsPerList: 100
```

The host scopes storage by instance ID. Keep that ID stable across upgrades. Adjust the limits on the component page. Reducing a limit preserves existing items. Completing, reopening and removing items still work when a list exceeds the new limit.

## Identity and privacy

The tool receives the owner ID from the runtime. In Telegram the sender ID is used by default. To share lists with your web chat, map your own numeric sender ID in `TELEGRAM_USER_ID_MAP` to the same value as `AGENT_OS_USER_ID`, for example `123456789:alice` and `alice`. Only map identities you want to share lists. Guests and unidentified Telegram senders cannot use the tool. A web chat without a user ID keeps its lists within that session.

Replies are visible to everyone in the destination chat. Use a private chat for personal content.

## Main and the management page

Main shows only counts for the configured owner, including the number of lists, open items and completed items. Open **Liste personali** to read that owner's lists and their contents. The management page uses the owner identity supplied by the host. Without a configured owner, the page shows no personal data. Other users' lists and anonymous web sessions stay separate.

Manage items in chat through `lists.manage`, where the host enforces the configured approval policy. The page has no list editing actions. Only the storage limits are editable there.

## Tool behavior

The `lists.manage` capability exposes `manage_lists` with three required fields.

| Action | listName | items | Result |
| --- | --- | --- | --- |
| `list` | `null` | `null` | Names and counts for this owner |
| `show` | Name | `null` | Open and completed labels |
| `add` | Name | Labels | Creates the list as needed and reopens completed matches |
| `complete` / `reopen` | Name | Labels | Marks the matching items done or open |
| `remove` | Name | Labels | Deletes those items and drops the list if it becomes empty |

Use 1–50 labels per edit, each up to 160 characters. List names can contain up to 64 characters. Matching ignores case, repeated whitespace and Unicode composition. Only exact labels match. An invalid or missing item cancels the entire edit. The plugin processes each owner's edits in order within one running instance and saves each batch in one database write.

## Development

From the PLAIOS workspace root after installing dependencies, run the following commands. The tests use SQLite and the workspace's discovery and agent loop with a local model stub. They require no credentials.

```sh
pnpm --filter @plaios/action-lists... build
pnpm --filter @plaios/action-lists typecheck
pnpm --filter @plaios/action-lists test
```
