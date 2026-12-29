# @plaios/output-video

Show a temporary card on one paired screen while PLAIOS keeps answering in chat or voice.
A request such as “Mostrami sulla TV la lista della spesa” can put a list on the TV.
A question about tonight’s TV listings does not authorize sharing.

## Set up the receiver

Enable `output-video.output` as `output:video` in Main. The plugin needs a scoped
database. The host supplies the authenticated owner from `AGENT_OS_USER_ID`. An event
bus is optional. If the owner is missing or anonymous, pairing and presentation stay disabled.

The receiver serves its own page and four HTTP endpoints. Keep this origin separate
from the dashboard. For a local test on the server, open `http://127.0.0.1:4788/`.
For another device, use a dedicated HTTPS origin reachable on your private network,
such as `https://display.example.test`.

| Setting | Default | What to set |
| --- | --- | --- |
| `host` | `127.0.0.1` | Loopback or a specific private IP address. Keep loopback when the proxy runs on the same host. |
| `port` | `4788` | Receiver HTTP port. Tests can use `0` for an ephemeral port. |
| `publicUrl` | Local address | HTTPS origin of the reverse proxy. An explicit port is allowed. Omit paths, credentials, query and fragment. |
| `allowedMediaOrigins` | Empty | Comma-separated HTTPS origins on port 443. Empty disables images and videos. |
| `ttlSeconds` | `90` | Lifetime of a card from creation, between 1 and 900 seconds. |
| `ackTimeoutMs` | `5000` | Time to wait for acceptance, between 50 and 20,000 milliseconds. The card expiry also ends the wait. |

Configure TLS on the proxy with a certificate trusted by each receiver. Setting
`publicUrl` alone does not enable TLS. Forward the entire origin to the receiver,
preserve the public `Host`, `Authorization` and `X-PLAIOS-Media-Origin` headers,
and allow long polls to remain open for more than 20 seconds. Disable caching,
redirects and request or response body logging. Never put a code or token in a URL.

## Pair a screen in Main

1. In Main, open **Schermi → Abbina uno schermo**. Select a profile and name the screen.
2. Check the input channel, any device or room filters and **TV condivisa**.
   Use the input labels below. The screen name is for the operator.
3. Choose **Crea codice monouso**. Enter all eight digits on the intended receiver
   within five minutes. Include leading zeroes. The code works once and is visible
   only on the page that issued it. Use **Annulla codice** before generating a replacement.
4. Keep the receiver listening and try a short request. Choose **Aggiorna** to check
   the pairing. **Connesso** means a poll or acknowledgement arrived in the last 45 seconds.

| Main profile | Input channel | Device | Room and privacy |
| --- | --- | --- | --- |
| Mac · chat | `web` | `mac` | PLAIOS Main on macOS and the embedded Mac chat. The client label only helps route displays. |
| Mac · desktop | `desktop` | `mac` by default | Match the configured room of the desktop input adapter if used. |
| Echo → TV | `voice-echo` | Leave empty unless supplied | Leave the room empty for a single Echo. Use an exact room such as `salotto` when supplied. Mark the TV shared. |
| iPhone | `voice-live` | `iphone` | Optional room. Usually private. |
| Ray-Ban → iPhone | `voice-live` | `rayban-meta` | Optional room. The iPhone displays the card. |
| Even G2 → iPhone | `voice-live` | `even-g2` | Optional room. The iPhone displays the card. |

The [Voice Echo adapter](../voice-echo/README.md) connects to an Echo configured for
Wyoming and supplies the owner, original utterance and `voice-echo` channel. Set
`VOICE_ECHO_ROOM=salotto` on that input and `salotto` on the TV pairing. If only one
Echo is present, leaving the room empty on both sides works too. A shared screen
also requires an explicit request to show the content on the TV.

Desktop marks its web chat requests with `X-Plaios-Client: mac`. This is a routing
hint, never a credential. Pair the web chat profile for those requests.

The desktop adapter uses its configured `device` and `room` for every attached Mac.
A computer’s reported name does not change the route. In Live Voice, select the
audio profile before starting the call. A fixed `VOICE_LIVE_DEVICE` takes precedence
over the browser selection. Use the same `VOICE_LIVE_ROOM` value when filtering by room.

An empty filter accepts any value for that field. A channel-only binding overlaps
a device-specific binding on the same channel and with the same privacy setting.
If two displays match, delivery stops. Remove the overlap instead of relying on
which screen is online. Each owner can pair up to 24 screens.

## Open the receiving app

- **Mac.** Open **Settings → Display** in PLAIOS Desktop, or choose **Use this Mac
  as a display only** at sign-in. Enter the receiver origin and code, then choose
  **Pair display**. The Mac command connection on port 4777 uses a separate credential.
- **Android TV.** In the Focus launcher, highlight the settings gear and hold **OK**.
  Open **Schermo PLAIOS**, enter the origin and code, select **Abbina questa TV**,
  then press Back. Keep Focus in the foreground unless the supported sidebar overlay
  is already enabled. The receiver cannot wake the TV.
- **iPhone or browser.** Open the receiver URL. On iPhone, use Safari’s **Add to Home
  Screen** and open the installed page before pairing. Keep the phone unlocked and
  the page visible. iOS can suspend background pages. The receiver cannot launch itself
  in the background or draw on the glasses. See the [browser instructions](receiver/README.md).

To stop receiving, disconnect in the client or choose **Revoca → Conferma revoca** in Main. If the
client is offline or its storage was cleared, revoke it in Main as well. A revoked
credential needs a fresh pairing. A disconnected screen clears its current card
at its local expiry time.

## Route a visual aid from a plugin

The output declares `companion: true`. Keep `video` out of primary and additional
text destinations. Calling `write()` without an authenticated origin fails.
The model calls `show_on_screen` with a single `content` object. The host supplies
the owner, original text, channel and optional device and room. Only an explicit
request to show something on TV selects a shared screen. A missing or ambiguous
TV never redirects the card to a private screen.

A tool producing a chart returns plain data to the agent. The agent can then
select `video.present` as a separate capability in the original turn. Calls
nested inside an ordinary plugin receive no display authority. The model
cannot supply a channel, user, room or recipient in the arguments.

```ts
import type { DisplayContent } from "@plaios/core/domain";

export function shoppingList(items: readonly string[]): DisplayContent {
  return { kind: "list", title: "Spesa", items };
}
```

Propagate approval decisions and errors. Only report acceptance after a successful
result with `delivered: true`. A timeout means delivery is unconfirmed. Keep the
answer on the original channel and avoid automatic retries. Never construct a receiver,
forge an origin, or call the display HTTP endpoints from a model tool.

## Diagnose an unconfirmed presentation

| Result | Check |
| --- | --- |
| `UNTRUSTED_ORIGIN` | Verify the authenticated owner, non-guest turn, input channel and original user text. |
| `NO_PAIRED_DISPLAY` or `AMBIGUOUS_DISPLAY` | Check the exact input labels and remove overlapping bindings. |
| `TV_REQUEST_REQUIRED` | Use a single explicit instruction such as “Mostra il grafico sulla TV”. |
| `INVALID_CONTENT` or `FRAME_TOO_LARGE` | Check the [frame limits and media rules](PROTOCOL.md). Shorten the card or choose an approved origin. |
| `ACK_TIMEOUT` or `EXPIRED` | Check the receiver, clock, HTTPS proxy and network. Acceptance is unknown. |
| `REPLACED`, `REVOKED`, `CANCELLED` or `SERVER_CLOSED` | A later card, revocation, cancellation or shutdown ended the wait. |

Pairings survive a restart with a persistent database. Card payloads and active codes
are transient. For wire-level details, see the [receiver protocol](PROTOCOL.md).
Run `pnpm --filter @plaios/output-video test` for local HTTP, SQLite and browser tests.
