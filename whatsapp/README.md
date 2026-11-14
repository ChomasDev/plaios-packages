# @plaios/whatsapp

WhatsApp for PLAIOS: input, output and a `send_whatsapp_message` action, on a **dedicated number** linked as a device (WhatsApp Web multi-device, via Baileys). No public URL needed.

- **Your number** (`ownerNumber`) gets the full agent, with your memory and tools.
- **Everyone else** gets a closed guest turn: no memories, no tools, no past conversations, built-in guardrails plus your `guestInstructions`. Who counts is set by `guests`: `off` (default: nobody, messages are forwarded to you), `allowlist` (`guestNumbers` plus anyone you messaged with the action) or `everyone`.
- Groups, status updates and your own messages are ignored. `/new` starts a fresh conversation.

## Photos, voice notes and replies

- **Images**: photos (with or without caption), stickers and image documents (JPEG, PNG, WebP, GIF) are downloaded, saved to a private temp file (mode 0600) and attached to the message, so the model sees them. Without a caption the agent is asked to describe the image. The file is deleted after the turn. Limit: `maxImageBytes` (default 10 MB).
- **Audio**: voice notes, audio files, audio documents, video notes and videos (only their audio track) are transcribed through the OpenAI transcription API and reach the agent as `[Voice message, transcribed]` followed by the text. Set `OPENAI_API_KEY` as an environment variable or secret: never write it in the yaml. Model and language are set with `WHATSAPP_TRANSCRIPTION_MODEL` (default `gpt-4o-mini-transcribe`) and `WHATSAPP_TRANSCRIPTION_LANGUAGE` (default `it`, `auto` to detect). Limits: `maxAudioBytes` (default and ceiling 25 MB) and `maxAudioSeconds` (default 600). Without a key a captioned video still passes its caption.
- **Replies**: a reply carries the quoted message to the agent: who wrote it (you or the agent), its date when this run saw it, and its text, caption or voice transcript.
- Too large, unreadable or untranscribable media get a clear reply. Guests get the same features (within their hourly limit) but never the technical reason of a failure.

## Link

1. Put a second SIM or eSIM in a phone and install WhatsApp (or WhatsApp Business) on it.
2. Install the package, set `ownerNumber`, open its page and scan the QR from that phone: *Linked devices › Link a device*. Or enter its number and use the pairing code.

The session lives in `authDirectory` (default `.agent-os/whatsapp`): treat it like a password.

Do not link your personal number: the agent would answer your friends. WhatsApp does not officially support automated personal accounts, so a number can be banned; keep volumes human.

## Example guest instructions

```
Rispondi per Go2Match, l'app delle serate con sfide fotografiche a sorpresa.
Con discoteche, event manager e PR: spiega cosa offre al locale (coinvolgere il pubblico
con le sfide, misurare ogni serata, promuovere gli eventi) e che non è biglietteria, liste
o tavoli. Per prezzi e iscrizione rimanda a https://go2match.app/locali.
Chiedi nome del locale e città e di' che verranno ricontattati. Su tutto il resto
prendi un messaggio.
```
