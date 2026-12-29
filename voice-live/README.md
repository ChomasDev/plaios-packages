# Live Voice input

Open PLAIOS over HTTPS or localhost and press the voice button in the corner of any
page. The call stays open in a small window while you use the rest. Drag the window
anywhere, or move it out of the page into a browser window of its own: the call goes
on. The browser sends microphone audio to OpenAI over WebRTC and plays an AI-generated
voice. The long-lived API key stays on the server.

Ask to see something and the app opens next to the call: “Apri le automazioni”, “Fammi
vedere le telecamere del giardino”, “Chiudi le liste”. The model can only open or close
the apps listed by the page. It cannot press anything inside them.

The page of the plugin, **Voce dal vivo**, chooses microphone, speaker and display
profile for this browser. **Prova la voce** starts a call there and shows the whole
transcript.

| Setting | Environment | Use |
| --- | --- | --- |
| `apiKey` | `PLAIOS_VOICE_API_KEY` | Dedicated voice key, takes precedence |
| `openaiApiKey` | `OPENAI_API_KEY` | Fallback key. A call needs one of these keys. |
| `model` | `VOICE_LIVE_MODEL` | Realtime or GPT-Live model ID, default `gpt-realtime-2.1` |
| `voice` | `VOICE_LIVE_VOICE` | Voice name such as `marin` (default) or a saved `voice_` ID |
| `profile` | Configure in Settings | `morbida` for expressive playback, empty for the original audio |
| `language` | `VOICE_LIVE_LANGUAGE` | Optional two-letter language such as `it` |
| `instructions` | `VOICE_LIVE_INSTRUCTIONS` | Additional personal voice instructions |
| `device` | `VOICE_LIVE_DEVICE` | Optional fixed display-routing label |
| `room` | `VOICE_LIVE_ROOM` | Optional fixed room for display routing |

## Choose a voice and model

**Realtime** uses a short-lived client secret to connect the browser to the
Realtime calls endpoint. The server configures transcription and offers tools
from the protected catalog. It runs each tool after matching the microphone
transcript to the response.

**GPT-Live** exchanges a WebRTC offer with the server, which opens a session with
`store: false`. The bridge returns the answer and a local session key. GPT-Live
does not use a Realtime client secret. A saved `voice_` ID with the default
model selects `gpt-live-1.2`. Other explicit model choices are preserved.
Use `VOICE_LIVE_VOICE` to keep a saved ID out of the dashboard settings.

GPT-Live delegates requests to the host's System 2 model. Set `language` to
`it` to enable direct handling of short Italian light and scene requests when
the catalog contains `home-assistant.control`. For example, “Metti le luci in
salotto al 30%” checks the actual devices first. A follow-up asking for other
scenes may reuse the room for a read. Writes require an explicit target and
go through the same approvals as other tools. Without System 2, the direct
commands still work and other delegated requests report the missing service.

The optional `morbida` profile processes incoming playback in an AudioWorklet.
It also adds Italian delivery instructions for `language: it`. Each conversation
has independent audio processing. This setting is separate from the local
device selection below.

## Pair a display

In **Dispositivo per gli schermi**, select the device you are using before
starting the conversation. The choice is stored in this browser. Use the same
channel, device and room when pairing the display.

| Selection | Channel | Device |
| --- | --- | --- |
| iPhone | `voice-live` | `iphone` |
| Ray-Ban Meta via iPhone | `voice-live` | `rayban-meta` |
| Even G2 via iPhone | `voice-live` | `even-g2` |
| No device preference | `voice-live` | Leave empty |

For a stationary setup, set `VOICE_LIVE_DEVICE=desk` and
`VOICE_LIVE_ROOM=studio` on the server. Pair the screen with channel
`voice-live`, device `desk` and room `studio`. The host setting locks the
profile for all calls on that input. A room can also be used with a local
profile. End the call before switching profiles.

Profiles describe the origin of a request. Select Bluetooth audio on the
iPhone separately. The plugin does not detect, pair or control glasses.
The display capability decides where to present the content and whether
a spoken request explicitly authorizes using a shared TV.

## Host contract and privacy

The web module exports `startCall` besides the page. The host uses it to draw the call
in its own window. The titles of the installed apps reach the voice model as the
choices of the `plaios_window` tool. With Realtime the browser runs that tool. With
GPT-Live the delegated answer carries the windows to open.

A page with agents also gives the model `plaios_agent`. `start` hands the page one
self-contained task and `show` opens the latest agent. The agent is a conversation of
that page, so it goes on when the user speaks again or hangs up. Requests that stay in
the call still stop at the next sentence. The host's own sub-agents are left out of
such a call, because they would stop too.

The host injects `ownerId` and a protected `CapabilityCatalog` through the
required `discovery` service. `memory`, `system2` and `env` are optional.
A missing or anonymous owner allows audio conversation only. The previous
plugin-level `userId` setting cannot grant access to personal tools or memories.
Update the host and the browser bundle together when migrating from the old bridge.

Each call receives a separate local session key. Ending the call, stopping the
input, or reaching the one-hour lifetime revokes it. Keep the dashboard and its
action endpoint restricted to the owner. The browser reports the microphone
transcript and profile. These are routing inputs, never proof of the speaker's
identity. The model supplies only tool arguments. With memory enabled, the
server sends recent personal memories to the selected voice model and stores
the conversation as working memory under the host owner. It also sends the end
of the owner's last calls (up to 4,000 characters), so a new call can go on from
the one before. PLAIOS lists every call in **Cronologia**, where it can be read
and continued in writing.

The [Realtime transcription events](https://developers.openai.com/api/docs/guides/realtime-transcription#handle-transcript-events)
may arrive out of order. Live Voice matches the audio item to its response and
waits up to five seconds for its transcript before dispatching tools. GPT-Live
keeps the two speakers' transcript fragments separate and accepts a single
delegation per user turn. Interrupted or untranscribed requests cannot reuse
an earlier utterance. The execution context carries the host user ID,
channel `voice-live`, the original user
transcript, and any bound device and room. Approval requests and denials are
passed back to the model. Review pending requests in Main, then ask again in
a new turn. A spoken confirmation cannot approve a pending action.

## Local checks

Build `@plaios/voice-profile` first, then run `pnpm --filter @plaios/voice-live test`
from the workspace root. The build bundles the shared effect into the browser's
worklet. The tests use simulated provider responses, audio samples and catalog
entries. They require no API key, microphone, speaker or home automation service.
