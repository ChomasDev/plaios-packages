# @plaios/desktop

The PLAIOS side of the [PLAIOS Desktop](https://github.com/ChomasDev/plaios-desktop) macOS app. One class, `DesktopAdapter`, is three things:

- **Input `desktop`**: text and voice messages from paired Macs, over an authenticated WebSocket (default `127.0.0.1:4777`).
- **Output `desktop`**: streams the answer to the Mac that asked. Answers routed here from other channels show as a notification on every paired Mac.
- **Tool `control_mac`**: `shell`, `applescript`, `open`, `screen` (visible text with x,y points), `click`, `type`, run on the user's Mac after they approve.

## Config

| Key | Env | Default | |
| --- | --- | --- | --- |
| `hostname` | `PLAIOS_DESKTOP_HOST` | `127.0.0.1` | `0.0.0.0` to pair a Mac on your network |
| `port` | `PLAIOS_DESKTOP_PORT` | `4777` | |
| `token` | `PLAIOS_DESKTOP_TOKEN` | random per reload | Set it to stay paired |
| `publicUrl` | `PLAIOS_DESKTOP_PUBLIC_URL` | `ws://hostname:port` | Behind a proxy, e.g. `wss://…` |
| `userId` | `AGENT_OS_USER_ID` | | Long-term memory owner |
| `device` | `PLAIOS_DESKTOP_DEVICE` | `mac` | Display routing label |
| `room` | `PLAIOS_DESKTOP_ROOM` | | Optional display room |

The page shows the address, the token and an **Open in PLAIOS Desktop** link (`plaios://pair?url=…&token=…`).

## Display routing

For a display paired with the desktop input, use channel `desktop`, device `mac`
and the same room as the adapter if one is configured. For a dedicated workstation,
set `device: studio-mac` and `room: studio` on both the adapter and the display binding.
These settings apply to all clients on this adapter. The Mac name from the pairing
frame is kept separately as `deviceName` for identification. A message cannot change
the route or the owner. The host's `ownerId` takes precedence over the legacy server
`userId` setting. Both spoken and typed messages carry their original text.

## Protocol

JSON text frames. The first client frame must be `{"type":"auth","token","device"}` within 5 s, or the socket closes with `4401`.

| Direction | Frame |
| --- | --- |
| app → host | `message { id, sessionId, text, voice }`, `result { callId, ok, data \| error }` |
| host → app | `ready`, `delta { id, text }`, `done { id }`, `error { id, message }`, `notify { text }`, `exec { callId, action, value, x, y }` |

Use `wss://` (a TLS proxy) for anything beyond localhost: the token and commands travel in the clear otherwise.
