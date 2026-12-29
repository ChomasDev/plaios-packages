# Telegram attachments

`@plaios/action-telegram-media` adds `send_telegram_media` (`telegram.send-media`) to PLAIOS. The owner asks for an attachment in a private Telegram chat. The action uploads it silently. The agent’s short reply follows with the usual notification. Only the Telegram input polls for updates.

## Setup

Enable the Telegram input and output. Use the same `TELEGRAM_BOT_TOKEN` and positive numeric `TELEGRAM_CHAT_ID` in the environment. Keep both out of the YAML file.

```yaml
- package: "@plaios/action-telegram-media"
  version: 0.1.0
  interface: action-telegram-media.action
  instanceId: action:telegram-media
  config:
    outboxDirectory: .agent-os/data/telegram/outbox
    timeoutMs: 45000
```

## Generate text without disk access

“Mandami la lista della spesa in un file di testo” can be fulfilled with a single tool call.

```json
{ "filename": "spesa.txt", "text": "Latte\nPane\nCaffè" }
```

TXT, Markdown (`.md`) and CSV accept up to 64 KiB of UTF-8 text in memory. The action never writes a file or creates a directory.

## Deliver an existing export

For “Inviami il grafico in PNG”, another tool must first finish writing the requested export to `.agent-os/data/telegram/outbox/grafico.png` under the PLAIOS project. The action accepts only the filename.

```json
{ "filename": "grafico.png", "text": null }
```

| Extensions | Delivery | Maximum size |
| --- | --- | --- |
| JPEG, JPG, PNG | [Photo](https://core.telegram.org/bots/api#sendphoto) | 10 MB |
| MP4 | [Video](https://core.telegram.org/bots/api#sendvideo) | 50 MB |
| PDF, TXT, MD, CSV | [Document](https://core.telegram.org/bots/api#senddocument) | 50 MB |

Telegram checks photo dimensions and may recompress photos. The action checks file signatures or UTF-8 before upload. Keep only finished, shareable exports in the outbox. The checks cannot detect every sensitive document.

## Boundaries

- The caller must be a non-guest Telegram turn with a user ID and a session belonging to the configured private chat. The tool has no recipient, URL or path argument.
- The current request must explicitly ask to send an attachment. The action checks common Italian and English phrases in the host's `metadata.originalText` and ignores the Telegram reply quote. If the check refuses an ambiguous request, name the format explicitly, for example “Mandami il PDF”.
- Use one extension. The filename stem starts with a letter or digit and allows letters, digits, spaces, underscores and hyphens up to 90 characters. No dotfiles, subdirectories, hardlinks or symlinks. PLAIOS excludes the default outbox from its web server. Custom paths use relative directory names with letters, digits, underscores or hyphens. Keep custom export folders outside any publicly served tree.
- The action remembers up to 128 recent upload attempts in memory by turn and filename. Repeating the same call shares its result, including uncertain delivery after a timeout. It never automatically retries an upload. Check the chat before requesting a fresh send.
- The settings page shows the relative export folder, size limits and timeout. It offers no upload operation. The bridge and tool results omit tokens, chat IDs, filenames and file contents.

Run `pnpm --filter @plaios/action-telegram-media test` from the workspace. All Bot API calls in the tests use an injected fake.
