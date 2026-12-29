# PLAIOS display protocol v1

A receiver is a passive display with a single revocable credential. It has no access to the
PLAIOS dashboard. The operator chooses the input channel, optional device and room, and
whether the display is shared when creating a pairing code in Main. Pairing is disabled
until the operator issues a code. See the [operator guide](README.md) for route examples.

## Connection and pairing

Use a dedicated HTTPS origin on a trusted host. The server listens separately on
`127.0.0.1:4788` by default. Local development with HTTP is limited to loopback or
an explicitly configured private network. Clients may be stricter. Desktop accepts
HTTP only on loopback. The standard Focus TV build permits it only on `127.0.0.1`
on the TV itself.

Pair against the receiver origin, without a path. Send the code as a string of eight
ASCII digits, including any leading zeroes. It expires after five minutes and can be
redeemed once. There is one outstanding code per running output. The server persists
the owner’s binding and a hash of the token. It keeps codes and frame bodies out of the
database. Restarting discards outstanding codes, frames and acknowledgements.

Treat the token as an opaque secret. Bind it to the paired server origin in a private
credential store. The browser receiver uses origin-scoped storage, so keep unrelated
scripts and apps off that origin. Never log the body or authorization header, place a
token in a URL, or follow redirects with credentials.

## HTTP requests

Except for pairing, use `Authorization: Bearer <token>`. Send an uncompressed UTF-8 JSON
object with `Content-Type: application/json` on POST. The server accepts at most 1,024
bytes per request body. GET has no body. A 200 response contains JSON. A 204 response
has no body. API responses use `Cache-Control: no-store`.

| Request | JSON body | Response |
| --- | --- | --- |
| `POST /api/pair` | `{"code":"01234567"}` | 200 with `{"displayId":"…","name":"…","token":"…"}` |
| `GET /api/frame` | None | 200 with a frame, or 204 on idle after up to 20 seconds |
| `POST /api/ack` | `{"id":"<frame-id>"}` | 204 on acceptance, or 409 if the frame is no longer current |
| `POST /api/unpair` | `{}` | 204 and immediate revocation of this credential |

The only query parameter is the optional cursor on `GET /api/frame?after=<last-frame-id>`.
Frame IDs contain 1–128 ASCII letters, digits, underscores or hyphens. Treat them as
opaque and URL-encode the cursor. Keep one poll active per receiver, including across
browser tabs. Use a request and proxy timeout longer than 20 seconds.

## Accept a frame

1. Validate the frame and expiry. Ignore a repeated or expired ID without reopening
   the card. Do not acknowledge expired or malformed content.
2. Replace any previous card. A `clear` frame closes it immediately. Render plain
   text using native controls or `textContent`. Never execute HTML, shell commands,
   intents or scripts. Keep focus with the current app.
3. Remember the accepted ID and acknowledge it promptly. If the reply is lost, retry
   the acknowledgement with the same ID. Do not present the card again or change
   focus on retry. A duplicate acknowledgement is accepted while that ID remains
   current and unexpired. Dismissing a frame must keep it dismissed across reconnects.
4. Resume polling with the last accepted ID. Clear the screen locally at the ISO 8601
   UTC expiry, including while offline. Recheck expiry on resume. Cancel any pending
   media work when a card is replaced, dismissed or cleared.

The server allows one pending frame per display. It drops the body on acceptance,
replacement, cancellation, revocation, timeout, expiry or shutdown. An acknowledgement
means that the **client accepted the frame**. It does not confirm that a person saw the
card, that a media download succeeded or that playback completed.

The default acknowledgement deadline is five seconds after creation. The default card
lifetime is 90 seconds from creation. The earlier deadline ends the server's wait. A
missing acknowledgement leaves delivery unconfirmed, even if a receiver rendered the card.
Do not automatically send a new copy or fall back to another display.

## Frame format

The host contract is `DisplayFrame` in `@plaios/core/domain`, defined in
`core/src/domain/display/display.ts`. All frames carry `id`, `expiresAt` and `kind`.
The server supplies the ID and UTC expiry. A complete encoded frame may use up to
256 KiB of UTF-8 JSON including escaping. Text fields must be nonblank and contain
no NUL characters. String limits count UTF-16 code units.

| Kind | Additional fields |
| --- | --- |
| `clear` | None |
| `text` | `title` and plain `body` up to 16,384 characters |
| `list` | `title` and `items: string[]` with 1–100 entries of up to 512 characters each |
| `chart` | `title` and `values: {label: string, value: number}[]` with 1–100 points, finite numbers and labels up to 160 characters |
| `image`, `video` | `title` and a media-only HTTPS `url` up to 4,096 characters after URL normalization |

Every non-clear frame requires a plain-text title of up to 160 characters. Send only
the listed fields. The following chart preserves both negative and positive values.

```json
{
  "id": "frame-example-01",
  "expiresAt": "2030-01-02T09:30:00.000Z",
  "kind": "chart",
  "title": "Saldo",
  "values": [{ "label": "Lunedì", "value": -2 }, { "label": "Martedì", "value": 5 }]
}
```

## Media isolation

An image or video requires an exact HTTPS origin in `allowedMediaOrigins`. Wildcards,
credentials, fragments and non-default media ports are rejected. The response to
`GET /api/frame` carries `X-PLAIOS-Media-Origin` for media frames. Verify the parsed URL's
origin against that header before fetching. Reject missing or mismatched origins.

Use a separate, bounded download without redirects, cookies or the receiver credential.
Check the MIME type and size. The browser needs CORS permission from the media server
for the receiver origin. Native receivers restrict media downloads to public addresses.
For broad compatibility, serve JPEG, PNG or WebP up to 4 MiB, or an MP4 up to 8 MiB
and 1080p with a supported H.264 video track. The TV displays video without audio.
See the [browser receiver notes](receiver/README.md) for its limits.

## Errors and recovery

| HTTP status | Receiver behavior |
| --- | --- |
| `400`, `413`, `415` | Correct the JSON shape, request size or content type before retrying. |
| `401` | During pairing, request a fresh code. Otherwise stop polling, clear the card and local credential, then pair again. |
| `403`, `404` | Check the configured origin, proxy host and exact endpoint. Never forward a credential to an alternate origin. |
| `409` on poll | Another poll is active. Stop duplicate listeners and retry with backoff. |
| `409` on acknowledgement | Drop the pending acknowledgement. The ID is stale or no longer eligible. Resume polling without replay. |
| `429`, `503`, network failure | Use bounded exponential backoff for transient failures, starting at one second and capping at 30 seconds. |

The server limits pairing attempts to 12 per minute and total requests to 3,000 per
minute per running output. It allows up to 64 simultaneous connections. If unpairing
cannot reach the server, erase the local credential and revoke the display in Main.
