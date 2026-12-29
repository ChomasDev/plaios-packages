# @plaios/voice-echo

Talk to PLAIOS through an Amazon Echo running `echo-dot-assist`. The same Echo
can speak announcements, answer out loud and send a requested visual to a paired TV.

## Set up the Echo

1. Configure `hassmic.conf` on the Echo with `PROTO=wyoming` and `ARGS="-D"`.
   Keep the Wyoming connection on a trusted network. One client connects at a time.
2. Enable `voice-echo.input` and `voice-echo.output` in Main. They share one connection.
   Set `VOICE_ECHO_HOST` and, if needed, `VOICE_ECHO_PORT` (default `16700`).
   Configure both voice and permissions on the **input** page.
3. Set `AGENT_OS_USER_ID` on the host. Configure an OpenAI key with GPT-Live
   access via `PLAIOS_VOICE_API_KEY` or the input’s secret `apiKey`. Otherwise the
   plugin asks the host environment service for `OPENAI_API_KEY`.
4. Enable discovery and System 2. The active System 2 runs delegated requests.
   Set `system2Instance` on the input to select another configured model.
5. On the input page, wait for the connection and speaker recognition to be ready.
   Choose **Record my voice**, say the wake word and speak alone for about 20
   seconds. Use **Record again** or **Delete** to replace or remove the profile.

The speaker model downloads once with a checksum check. Enrollment and speaker
matching run locally. Keep `.agent-os/voice-echo/` private. It contains the model
and a `state.json` file with the voice print and daily usage. Ordinary live
conversation audio goes to GPT-Live. Delegated transcripts go to System 2.
Anyone in the room can hear the reply.

## Choose who can use tools

A personal request needs both a configured host owner and a matching voice.
Missing enrollment, an unavailable model, a short phrase or an uncertain match
gives the speaker guest access. Use a full sentence. A recording or cloned voice
can fool speaker recognition, so limit voice permissions and use approvals for
sensitive operations.

| Input setting | Default | Effect |
| --- | --- | --- |
| `ownerCapabilities` | `*` | All registered tools, subject to host policy. Use comma-separated capability IDs or `none` for a narrower set. |
| `guestCapabilities` | `home-assistant.control` | Guest allowlist. Use `none` to disable tools for guests. Screens are always excluded. |
| `guestBlockedDomains` | `lock,cover,camera` | Blocks named entity IDs in tool arguments. Only `none` clears the block. |
| `speakerThreshold` | `0.6` | Higher values require a closer voice match. Range 0.3 to 1. |
| `liveModel`, `voice`, `language` | `gpt-live-1.2`, `marin`, `it` | Live model, built-in voice or saved `voice_` ID, and ISO language. |
| `profile`, `instructions` | Empty | Set `morbida` for gentle compression and the warm Italian voice style. Custom instructions are appended. |
| `idleSeconds`, `dailyMinutes`, `bargeInLevel` | `10`, `60`, `0.02` | Silence cutoff, daily Live budget and interruption threshold. |

The entity filter can only check explicit IDs. Keep free-text tools such as
`home-assistant.jev` off the guest list and block `script` and `scene` if yours
can operate sensitive devices. A host policy can further limit allowed tools.

Every tool runs through the host’s read-only `CapabilityCatalog`. When Main asks
for approval, review the action there and repeat the same request after granting
it. A spoken confirmation cannot approve a pending action. A denial stops retries
for that turn. A new utterance or a closed conversation cancels pending work.
Actions already carried out can still have effects.

If memory is enabled, PLAIOS saves recognised owner turns and their spoken
answers after the conversation closes. Guest turns use a separate session and
carry no user identity. Owner and guest transcripts are separated before being
sent to System 2.

## Show a visual on a TV

Enable the companion output `output-video.output`. If you narrowed the owner
allowlist, include `video.present`. In **Main → Schermi → Abbina uno schermo**,
select **Echo → TV**, keep **TV condivisa** enabled and enter the one-time code
on the receiver. Keep the receiver open on a trusted HTTPS origin reachable
from the TV.

For one Echo, leave both device and room filters empty. With several rooms,
set `VOICE_ECHO_ROOM` (for example `salotto`) or `VOICE_ECHO_DEVICE` on the
input and match those exact labels when pairing. Avoid overlapping filters.
Try “Mostrami la lista della spesa sulla TV”. A shared screen requires a single
explicit TV request. Ambiguous requests and unavailable or overlapping displays
cannot redirect that TV request to a private screen.

The host supplies the owner ID. The input passes it as `userId` only for a
recognised speaker, along with `channel: "voice-echo"`, the current microphone
transcript as `originalText`, optional configured `device` and `room`, and the
turn’s cancellation signal. The model supplies the content. Model arguments,
delegation events and conversation history cannot choose the screen or identity.
Every capability declaring `display.present` is excluded for guests, even with
a wildcard or an explicit grant.

The primary answer stays on the Echo. The screen must acknowledge the frame
before the voice can report delivery. Acknowledgement means the receiver accepted
it. Playback and actual viewing remain unknown. On timeout, check the pairing
and receiver in Main before trying again. Revoke unused pairings in Main.

## Upgrade from 0.1

Keep the existing data directory, voice settings and permission lists. Remove
any input `userId` setting and configure `AGENT_OS_USER_ID` on the host. An old
`userId` value is ignored. The host now injects the required System 2 and
catalog services. Memory and the scoped environment service are optional.
Without the environment service, configure the dedicated voice key.

Version 0.2.0 uses the shared `@plaios/voice-profile` library. The browser voice
plugin can be installed or removed independently. Existing saved voices and
the `morbida` profile continue to work. Display routing is optional.
