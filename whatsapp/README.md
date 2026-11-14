# @plaios/whatsapp

WhatsApp for PLAIOS: input, output and a `send_whatsapp_message` action, on a **dedicated number** linked as a device (WhatsApp Web multi-device, via Baileys). No public URL needed.

- **Your number** (`ownerNumber`) gets the full agent, with your memory and tools.
- **Everyone else** gets a closed guest turn: no memories, no tools, no past conversations, built-in guardrails plus your `guestInstructions`. Who counts is set by `guests`: `off` (default: nobody, messages are forwarded to you), `allowlist` (`guestNumbers` plus anyone you messaged with the action) or `everyone`.
- Groups, status updates and your own messages are ignored. `/new` starts a fresh conversation.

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
