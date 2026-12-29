import { validSdp, type AudioProfile, type VoiceBridge } from "./session.js";

const ICE_TIMEOUT_MS = 10_000;

async function gatherCandidates(pc: RTCPeerConnection, signal: AbortSignal) {
  if (pc.iceGatheringState === "complete") return;

  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => finish(new Error("WebRTC network discovery timed out")), ICE_TIMEOUT_MS);
    const abort = () => finish(signal.reason);
    const check = () => {
      if (pc.iceGatheringState === "complete") finish();
    };

    function finish(error?: unknown) {
      clearTimeout(timeout);
      signal.removeEventListener("abort", abort);
      pc.removeEventListener("icegatheringstatechange", check);

      if (error) reject(error);
      else resolve();
    }

    signal.addEventListener("abort", abort, { once: true });
    pc.addEventListener("icegatheringstatechange", check);
    check();
  });
}

async function realtimeAnswer(sdp: string, clientSecret: string, signal: AbortSignal) {
  const answer = await fetch("https://api.openai.com/v1/realtime/calls", {
    method: "POST",
    body: sdp,
    signal,
    redirect: "error",
    headers: {
      Authorization: `Bearer ${clientSecret}`,
      "Content-Type": "application/sdp",
    },
  });

  if (!answer.ok) {
    throw new Error(`Realtime call failed (${answer.status})`);
  }

  return answer.text();
}

/** Install event handling before the remote peer can start the data channel. */
export async function exchangeOffer(
  pc: RTCPeerConnection,
  bridge: VoiceBridge,
  profile: AudioProfile | undefined,
  signal: AbortSignal,
  onSession: (key: string) => void,
) {
  await pc.setLocalDescription(await pc.createOffer());
  signal.throwIfAborted();

  const live = bridge.model.startsWith("gpt-live");
  if (live) await gatherCandidates(pc, signal);

  signal.throwIfAborted();
  const offer = pc.localDescription?.sdp;
  if (!validSdp(offer) || pc.signalingState === "closed") {
    throw new Error("WebRTC offer unavailable");
  }

  // Omitting an unset profile keeps the host's JSON argument list free of null placeholders.
  const args: [AudioProfile?] = profile ? [profile] : [];
  const session = live ? await bridge.connectLive(offer, ...args) : await bridge.createSession(...args);

  if (signal.aborted) {
    await bridge.endSession(session.sessionKey);
    return;
  }

  const expectedTransport = live
    ? "sdp" in session && !("clientSecret" in session)
    : "clientSecret" in session && !("sdp" in session);

  if (!expectedTransport) {
    await bridge.endSession(session.sessionKey);
    throw new Error("Unexpected voice session transport");
  }

  onSession(session.sessionKey);
  const sdp = "sdp" in session ? session.sdp : await realtimeAnswer(offer, session.clientSecret, signal);
  signal.throwIfAborted();

  if (!validSdp(sdp)) {
    throw new Error("Invalid WebRTC answer");
  }

  await pc.setRemoteDescription({ type: "answer", sdp });
}
