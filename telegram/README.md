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
and `@plaios/telegram/web/output`. Both include editable configuration; the
input view displays polling and received-message data, while the output view
displays delivery status and recent sends.
