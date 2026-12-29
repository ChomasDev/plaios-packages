# PLAIOS Telegram Plugin

Telegram input and output interfaces backed by Bot API long polling.

Use one shared adapter instance for input and output so responses are correlated
with the chat currently being handled:

```ts
import { TelegramAdapter } from "@plaios/telegram";

const telegram = new TelegramAdapter({
  botToken: process.env.TELEGRAM_BOT_TOKEN!,
  chatId: process.env.TELEGRAM_CHAT_ID!,
});

await telegram.start(async (message) => {
  await telegram.write(`Received: ${message.text}`);
});
```

The same constructor is exported as `TelegramInput` and `TelegramOutput` for
interface-specific discovery. The adapter accepts text, photos, voice notes,
audio files and video messages, supports `/new` to rotate the conversation
session, and splits long output messages.

## Conversations

In the default setup, a user can send “Cercami un treno”, “per Roma” and
“domani alle 8” as three quick texts. The agent gets one turn, with a newline
between texts. While it works the bot keeps polling. Later requests wait in
arrival order, so they see the previous answer and never overlap in memory.
The first message supplies the input ID and `metadata.messageIds` records the
whole burst. The original delivery time is available as `metadata.telegramSentAt`.
A queued turn is dated after the previous answer for chronological recall.

A pause ends the group, as do slash commands, replies, forwards, media, changes
of sender or topic, ten texts or six seconds. Albums keep their own two-second
window. `/new` starts a fresh session at its position in the queue. It does not
cancel previous work. Forum topics have separate sessions.

The bot sends a complete paragraph as soon as the model produces a blank line.
A single newline keeps a list together. Long, unbroken prose can split at a
sentence. Short answers stay in one message. After the configured number of
bubbles, the last message keeps any remaining paragraphs. Telegram's
4,096-character limit still applies. The host saves a single answer in
conversation memory, and every delivered bubble can be quoted individually.

For long tasks, the orchestrator can offer the agent `send_telegram_update`
(`telegram.progress`). It can send one short, silent finding during the
active Telegram turn, before the final answer. It accepts no recipient and
cannot send outside that turn or from a guest. An example request is
“Confronta le opzioni e tienimi aggiornato mentre cerchi”.

### Tuning

Configure the **first** Telegram interface in the component list, usually
`telegram.input`. The host shares its instance and settings with
`telegram.output`. Environment variables work for either order.

| Option | Environment | Default | Effect |
| --- | --- | --- | --- |
| `inputDebounceMs` | `TELEGRAM_INPUT_DEBOUNCE_MS` | 1500 | Quiet time in ms, from 0 to 5000. Use 0 for one turn per text. |
| `maxReplyBubbles` | `TELEGRAM_MAX_REPLY_BUBBLES` | 3 | From 1 to 6. Use 1 to keep paragraphs together. |
| `bubbleDelayMs` | `TELEGRAM_BUBBLE_DELAY_MS` | 1100 private, 3100 group | Minimum gap between sends in ms. Time spent waiting for the model counts. |
| `silentFollowups` | `TELEGRAM_SILENT_FOLLOWUPS` | true | Only the first bubble of a reply rings. |

The queue holds up to 100 updates locally and leaves further updates with
Telegram. With a database, the pending messages and update cursor are saved
together before the next poll. The agent claims a turn before starting work.
After a crash, pending messages resume but a turn already claimed is never
automatically executed twice. Without a database the queue lives in memory.
Session IDs are reset when the adapter is recreated. The settings pages show
counts and timestamps without exposing chat content.

The bot observes Telegram's [flood control](https://core.telegram.org/bots/api#responseparameters)
and [chat limits](https://core.telegram.org/bots/faq#my-bot-is-hitting-limits-how-do-i-avoid-this).
Only an explicit rate-limit rejection gets an automatic send retry. A timeout
after sending is ambiguous, so the bot avoids duplicating the message.

For personal checklists and files, add [Personal lists](../action-lists)
and [Telegram attachments](../action-telegram-media). Neither plugin starts
a second polling connection.

## Photos

Photos are kept in `photoDirectory` (default `.agent-os/data/telegram/photos`,
one file per photo named `<date>-<message id>.<ext>`), not in a temporary
folder, so the agent can still hand them to a tool in a later turn. They reach
the model as image attachments, and the message text ends with their paths:

```text
fai il render

[3 photos saved on the server, still usable by tools and in later messages:
/home/me/agent/.agent-os/data/telegram/photos/2026-11-23-1201.jpg
...
]
```

An album (several photos sent together) arrives from Telegram as separate
messages with one `media_group_id`. The adapter waits briefly for the whole
album and hands it to the agent as one turn, with all the photos and the
album's caption. The metadata carries `photoPaths` and `mediaGroupId`.

Replying to a photo later includes where it was saved. Photos older than
`photoRetentionDays` (default 30) are deleted when the adapter starts.

## Replies

When the user replies to a message, the agent receives the replied-to message
before the user's text:

```text
[In reply to your earlier message, sent 2026-11-08 14:32 UTC]
Dentist at 15:00
[End of replied-to message]

move it to friday
```

The author is "your earlier message" (the assistant) or "an earlier message from
the user". When the user quotes only part of the message, only the `Quoted part`
is included. Replied-to text is cut at 1500 characters. Voice notes, audio,
video messages, photos and documents are named in the header, with their
transcript or caption when there is one. The input metadata carries
`replyToMessageId`, `replyToRole`, `replyToSessionId` and `replyQuote`.

The adapter keeps the messages it sent and the transcripts of voice messages in
its scoped database (`messages` table, newest 1000 kept). The Bot API does not
return those transcripts later, and the stored copy also identifies the
assistant's messages and their session. Without a database it keeps the latest
200 in memory.

## Voice and audio

Voice notes, audio files and video messages are downloaded with `getFile`,
transcribed with the OpenAI transcription API and passed to the agent as text:

```text
[Voice message, transcribed]
ciao, ricordami il latte
Caption: for tomorrow
```

| Option | Env | Default |
| --- | --- | --- |
| `openaiApiKey` | `OPENAI_API_KEY` | none: voice is refused with a clear reply |
| `transcriptionModel` | `TELEGRAM_TRANSCRIPTION_MODEL` | `gpt-4o-mini-transcribe` (`whisper-1` also works) |
| `transcriptionLanguage` | `TELEGRAM_TRANSCRIPTION_LANGUAGE` | `it`; `auto` lets the model detect it |
| `maxAudioBytes` | `TELEGRAM_MAX_AUDIO_BYTES` | 20 MB, also the Bot API download limit |
| `maxAudioSeconds` | `TELEGRAM_MAX_AUDIO_SECONDS` | 600 |
| `transcriptionTimeoutSeconds` | `TELEGRAM_TRANSCRIPTION_TIMEOUT_SECONDS` | 60 |

The API key is a `secret` config entry, so keep it in the environment or the
PLAIOS secrets store rather than in the yaml file. Audio that is too large, too
long, silent, or fails to transcribe is answered with a message that explains
why, and the agent is not called.

The plugin also exports separate React screens from `@plaios/telegram/web/input`
and `@plaios/telegram/web/output`. Both include editable configuration and counts since startup.
