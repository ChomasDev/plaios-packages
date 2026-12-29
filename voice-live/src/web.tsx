"use client";

import { useEffect, useRef, useState } from "react";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  ConfigurationEditor,
  InstanceSummary,
  Label,
  MicrofrontendFrame,
  type MicrofrontendProps,
} from "@plaios/microfrontend";
import { MORBIDA } from "@plaios/voice-profile/profile";
import { exchangeOffer } from "./connection.js";
import { LiveEvents } from "./live-events.js";
import { isProfile, profiles, type VoiceBridge } from "./session.js";
import { record, VoiceEvents, type VoiceLine, type VoiceOutput } from "./voice-events.js";

type Status = "idle" | "connecting" | "live";

interface ActiveCall {
  abort: AbortController;
  frame: number;
  pc?: RTCPeerConnection;
  mic?: MediaStream;
  audio?: AudioContext;
  events?: VoiceEvents | LiveEvents;
  receiver?: HTMLAudioElement;
  timeout?: ReturnType<typeof setTimeout>;
  end?(): Promise<null>;
}

const START_TIMEOUT_MS = 35_000;

// Keep device selection local to the browser that owns the microphone.
const INPUT_KEY = "plaios.voice-live.input";
const OUTPUT_KEY = "plaios.voice-live.output";
const canPickOutput = typeof HTMLMediaElement !== "undefined" && "setSinkId" in HTMLMediaElement.prototype;

export default function VoiceLiveMicrofrontend({
  component,
  data,
  onSaveConfig,
}: MicrofrontendProps<VoiceBridge>) {
  const [status, setStatus] = useState<Status>("idle");
  const [error, setError] = useState<string>();
  const [lines, setLines] = useState<VoiceLine[]>([]);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const callRef = useRef<ActiveCall>(null);
  const levelsRef = useRef({ user: 0, assistant: 0 });
  const playerRef = useRef<HTMLAudioElement>(null);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [inputId, setInputId] = useStoredChoice(INPUT_KEY);
  const [outputId, setOutputId] = useStoredChoice(OUTPUT_KEY);
  const [choice, setChoice] = useStoredChoice(`plaios.voice-live.profile.${component.instanceId}`);
  const profile = !data?.device && isProfile(choice) ? choice : undefined;

  const refreshDevices = () => void navigator.mediaDevices?.enumerateDevices().then(setDevices).catch(() => undefined);
  useEffect(() => {
    refreshDevices();
    navigator.mediaDevices?.addEventListener("devicechange", refreshDevices);
    return () => navigator.mediaDevices?.removeEventListener("devicechange", refreshDevices);
  }, []);
  // Browsers hide device names and ids until the page may use the microphone.
  const hidden = devices.some((device) => device.kind === "audioinput" && !device.label);
  const unlockDevices = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach((track) => track.stop());
      refreshDevices();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    }
  };
  // The speaker can change mid-call; the microphone is picked when the call starts.
  useEffect(() => {
    if (canPickOutput && playerRef.current) void playerRef.current.setSinkId(outputId).catch((caught: unknown) => setError(`Speaker: ${String(caught)}`));
  }, [outputId]);

  const stop = () => {
    const call = callRef.current;
    if (!call) return;

    callRef.current = null;
    clearTimeout(call.timeout);
    const closing = call.events?.close();
    call.abort.abort();
    cancelAnimationFrame(call.frame);
    call.pc?.close();
    call.mic?.getTracks().forEach((track) => track.stop());
    void call.audio?.close();

    if (call.receiver) call.receiver.srcObject = null;

    if (playerRef.current) playerRef.current.srcObject = null;

    playerRef.current = null;
    levelsRef.current = { user: 0, assistant: 0 };
    setStatus("idle");

    void Promise.resolve(closing).finally(() => call.end?.()).catch(() => {
      if (!callRef.current) setError("Could not confirm session closure with PLAIOS.");
    });
  };

  const newChat = () => {
    stop();
    setLines([]);
    setError(undefined);
  };

  const start = async () => {
    if (!data?.configured || callRef.current) return;

    const call: ActiveCall = { abort: new AbortController(), frame: 0 };
    callRef.current = call;
    setStatus("connecting");
    setError(undefined);

    const fail = (message: string) => {
      if (callRef.current !== call) return;

      setError(message);
      stop();
    };

    try {
      if (!navigator.mediaDevices) {
        throw new Error("Microphone access needs HTTPS or http://localhost.");
      }

      const live = data.model.startsWith("gpt-live");
      const processed = data.profile === MORBIDA;
      const audio = new AudioContext();
      call.audio = audio;

      if (processed && (!audio.audioWorklet || typeof AudioWorkletNode === "undefined")) {
        throw new Error("Morbida requires AudioWorklet support. Clear the voice profile to use original audio.");
      }

      await audio.resume();
      if (callRef.current !== call) return;

      const mic = await navigator.mediaDevices.getUserMedia({ audio: inputId ? { deviceId: inputId } : true });

      if (callRef.current !== call) {
        mic.getTracks().forEach((track) => track.stop());
        return;
      }

      call.mic = mic;
      refreshDevices();
      const [track] = mic.getAudioTracks();
      if (!track) throw new Error("The selected microphone did not supply an audio track.");

      const pc = new RTCPeerConnection();
      call.pc = pc;
      pc.addTrack(track, mic);
      meter(audio, mic, (level) => { levelsRef.current.user = level; });

      const player = new Audio();
      player.autoplay = true;
      playerRef.current = player;

      if (canPickOutput && outputId) {
        await player.setSinkId(outputId).catch(() => setOutputId(""));
      }

      if (processed) {
        await audio.audioWorklet.addModule(new URL("./worklet.js", import.meta.url));
      }

      if (callRef.current !== call) return;

      pc.ontrack = (event) => {
        if (event.track.kind !== "audio" || callRef.current !== call) return;

        try {
          const stream = event.streams[0] ?? new MediaStream([event.track]);
          const playback = processed ? processVoice(audio, stream, call, fail) : stream;
          player.srcObject = playback;
          void player.play().catch(() => fail("Unable to play the voice on this speaker."));
          meter(audio, playback, (level) => { levelsRef.current.assistant = level; });
        } catch {
          fail("Unable to start voice playback.");
        }
      };

      const channel = pc.createDataChannel("oai-events");
      const ui: VoiceOutput = {
        push: (line) => setLines((previous) => [...previous.slice(-49), line]),
        send: (event) => {
          if (channel.readyState === "open") channel.send(JSON.stringify(event));
        },
        error: (message) => {
          if (callRef.current === call) setError(message);
        },
      };

      channel.onmessage = async (message) => {
        if (callRef.current !== call) return;

        try {
          const event: unknown = JSON.parse(message.data);
          if (!record(event)) return;

          if (live && event.type === "error") return fail("GPT-Live reported an error.");

          if (live && event.type === "session.closed") return stop();

          if (live && event.type === "session.started") {
            clearTimeout(call.timeout);
            setStatus("live");
          }

          await call.events?.handle(event);
        } catch {
          ui.error("Could not process this voice event.");
        }
      };
      channel.onclose = () => fail("Voice connection closed.");
      pc.onconnectionstatechange = () => {
        if (["failed", "disconnected", "closed"].includes(pc.connectionState)) {
          fail(`Connection ${pc.connectionState}`);
        }
      };

      call.timeout = setTimeout(() => fail("The voice session did not start in time."), START_TIMEOUT_MS);

      await exchangeOffer(pc, data, profile, call.abort.signal, (key) => {
        call.end = () => data.endSession(key);
        call.events = live ? new LiveEvents(data, key, ui) : new VoiceEvents(data, key, ui);
      });

      if (callRef.current !== call) return;

      if (canvasRef.current) drawLoop(canvasRef.current, levelsRef, callRef);

      if (!live) {
        clearTimeout(call.timeout);
        setStatus("live");
      }
    } catch (caught) {
      fail(caught instanceof Error ? caught.message : "Could not connect the voice session.");
    }
  };

  useEffect(() => stop, []);

  return (
    <MicrofrontendFrame component={component} title="Live Voice" description="Talk to PLAIOS using an AI-generated voice and review the tools used during the call.">
      <div className="grid gap-4 xl:grid-cols-[minmax(0,1.4fr)_minmax(22rem,0.6fr)]">
        <div className="space-y-4">
          <Card>
            <CardHeader>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <CardTitle>Voice session</CardTitle>
                  <CardDescription>
                    {data?.model} · voice {data?.voice ?? "marin"}{data?.profile === MORBIDA && " · Voce 3 · Morbida"}
                  </CardDescription>
                </div>
                <Badge variant={status === "live" ? "default" : "secondary"}>{status}</Badge>
              </div>
            </CardHeader>
            <CardContent className="flex flex-col items-center gap-6 py-6">
              <canvas ref={canvasRef} width={320} height={320} className="h-64 w-64" aria-label="Voice activity" />
              {status === "idle"
                ? <Button onClick={() => void start()} disabled={!data?.configured}>Start talking</Button>
                : <Button variant="outline" onClick={stop}>
                    {status === "connecting" ? "Cancel" : "End conversation"}
                  </Button>}
              <div className="grid w-full max-w-md gap-3 sm:grid-cols-2">
                <DevicePicker
                  label="Microphone"
                  kind="audioinput"
                  devices={devices}
                  value={inputId}
                  onChange={setInputId}
                  disabled={status !== "idle"}
                />
                {canPickOutput && (
                  <DevicePicker
                    label="Speaker"
                    kind="audiooutput"
                    devices={devices}
                    value={outputId}
                    onChange={setOutputId}
                  />
                )}
                <div className="col-span-full grid gap-1.5">
                  {data?.device ? (
                    <p className="text-sm">Audio profile set by host · {data.device}</p>
                  ) : (
                    <>
                      <Label htmlFor="voice-live-profile" className="text-xs text-muted-foreground">
                        Audio profile for displays
                      </Label>
                      <select
                        id="voice-live-profile"
                        className="h-9 min-w-0 rounded-md border bg-background px-2 text-sm"
                        disabled={status !== "idle"}
                        value={profile ?? ""}
                        onChange={(event) => setChoice(event.target.value)}
                      >
                        <option value="">No device preference</option>
                        {Object.entries(profiles).map(([id, name]) => (
                          <option key={id} value={id}>{name}</option>
                        ))}
                      </select>
                      <p className="text-xs text-muted-foreground">
                        Saved in this browser. Choose Bluetooth audio in your phone settings.
                      </p>
                    </>
                  )}
                  {data?.room && <p className="text-xs text-muted-foreground">Room · {data.room}</p>}
                </div>
              </div>
              {data?.personal === false && (
                <p className="text-xs text-muted-foreground">
                  Tools and personal memories are unavailable until the host identifies the owner.
                </p>
              )}
              {typeof navigator !== "undefined" && !navigator.mediaDevices
                ? <p className="text-xs text-muted-foreground">Choosing devices needs HTTPS or http://localhost.</p>
                : hidden && status === "idle" && <Button variant="outline" size="sm" onClick={() => void unlockDevices()}>Allow microphone to list devices</Button>}
              {status === "live" && <p className="text-xs text-muted-foreground">End the conversation to switch microphone or audio profile.</p>}
              {data?.configured === false && <p className="text-xs text-muted-foreground">Set PLAIOS_VOICE_API_KEY or OPENAI_API_KEY to enable the voice session.</p>}
              {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div><CardTitle>Transcript</CardTitle><CardDescription>What was said and which tools ran.</CardDescription></div>
                <Button variant="outline" size="sm" onClick={newChat} disabled={status === "connecting" || (lines.length === 0 && status === "idle")}>New chat</Button>
              </div>
            </CardHeader>
            <CardContent aria-live="polite" className="space-y-2 break-words">
              {lines.length === 0 && <p className="text-xs text-muted-foreground">Nothing yet.</p>}
              {lines.map((line, index) => (
                <p key={index} className={`text-sm ${line.role === "tool" ? "font-mono text-xs text-muted-foreground" : line.role === "user" ? "" : "text-primary"}`}>
                  <span className="mr-2 text-[10px] uppercase tracking-[0.18em] text-muted-foreground">{line.role}</span>{line.text}
                </p>
              ))}
            </CardContent>
          </Card>
        </div>
        <div className="space-y-4">
          <ConfigurationEditor component={component} onSaveConfig={onSaveConfig} />
          <InstanceSummary component={component} />
        </div>
      </div>
    </MicrofrontendFrame>
  );
}

function processVoice(
  audio: AudioContext,
  stream: MediaStream,
  call: ActiveCall,
  fail: (message: string) => void,
): MediaStream {
  // Chromium needs a playing receiver to feed the remote track to Web Audio.
  const receiver = new Audio();
  receiver.muted = true;
  receiver.srcObject = stream;
  call.receiver = receiver;
  void receiver.play().catch(() => fail("Unable to start the incoming voice track."));

  const effect = new AudioWorkletNode(audio, "plaios-voice", { outputChannelCount: [1] });
  effect.onprocessorerror = () => fail("Voice processing failed.");
  const speaker = audio.createMediaStreamDestination();
  audio.createMediaStreamSource(stream).connect(effect).connect(speaker);

  return speaker.stream;
}

function DevicePicker({ label, kind, devices, value, onChange, disabled }: {
  label: string;
  kind: MediaDeviceKind;
  devices: readonly MediaDeviceInfo[];
  value: string;
  onChange: (deviceId: string) => void;
  disabled?: boolean;
}) {
  // Chrome also lists "default" and "communications" aliases; "System default" covers them.
  const options = devices.filter((device) => device.kind === kind && !["default", "communications", ""].includes(device.deviceId));
  const id = `voice-live-${kind}`;
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id} className="text-xs text-muted-foreground">{label}</Label>
      <select id={id} className="h-9 rounded-md border bg-background px-2 text-sm" value={options.some((device) => device.deviceId === value) ? value : ""} disabled={disabled} onChange={(event) => onChange(event.target.value)}>
        <option value="">System default</option>
        {options.map((device, index) => <option key={device.deviceId} value={device.deviceId}>{device.label || `${label} ${index + 1}`}</option>)}
      </select>
    </div>
  );
}

function useStoredChoice(key: string): [string, (value: string) => void] {
  const [value, setValue] = useState(() => {
    try {
      return localStorage.getItem(key) ?? "";
    } catch {
      return "";
    }
  });

  return [value, (next) => {
    setValue(next);

    try {
      localStorage.setItem(key, next);
    } catch {
      // Private browsing may disable storage. Keep the choice for this page.
    }
  }];
}

/** Feeds a smoothed 0..1 loudness level from a stream into `onLevel` every animation frame. */
function meter(audio: AudioContext, stream: MediaStream, onLevel: (level: number) => void): void {
  const analyser = audio.createAnalyser();
  analyser.fftSize = 512;
  analyser.smoothingTimeConstant = 0.6;
  audio.createMediaStreamSource(stream).connect(analyser);
  const samples = new Uint8Array(analyser.fftSize);
  let level = 0;
  const tick = () => {
    if (audio.state === "closed") return;
    analyser.getByteTimeDomainData(samples);
    let sum = 0;
    for (const sample of samples) { const value = (sample - 128) / 128; sum += value * value; }
    level = level * 0.7 + Math.min(1, Math.sqrt(sum / samples.length) * 4) * 0.3;
    onLevel(level);
    requestAnimationFrame(tick);
  };
  tick();
}

/** GPT-voice style blob: a glowing sphere that breathes and jumps with whoever is speaking. */
function drawLoop(
  canvas: HTMLCanvasElement,
  levels: { current: { user: number; assistant: number } },
  call: { current: { frame: number } | null },
): void {
  const context = canvas.getContext("2d")!;
  const { width, height } = canvas;
  const cx = width / 2;
  const cy = height / 2;
  const base = width * 0.22;
  const draw = (time: number) => {
    if (!call.current) return;
    const { user, assistant } = levels.current;
    const level = Math.max(user, assistant);
    const t = time / 1000;
    context.clearRect(0, 0, width, height);

    const radius = base * (1 + level * 0.55);
    context.beginPath();
    for (let step = 0; step <= 128; step += 1) {
      const angle = (step / 128) * Math.PI * 2;
      const wobble = 1
        + 0.05 * Math.sin(3 * angle + t * 1.7)
        + 0.03 * Math.sin(5 * angle - t * 2.3)
        + level * 0.18 * Math.sin(7 * angle + t * 9);
      const r = radius * wobble;
      const x = cx + Math.cos(angle) * r;
      const y = cy + Math.sin(angle) * r;
      if (step === 0) context.moveTo(x, y); else context.lineTo(x, y);
    }
    context.closePath();

    // Blue when the assistant speaks, white/cyan while the user talks.
    const speaking = assistant >= user;
    const gradient = context.createRadialGradient(cx - radius * 0.3, cy - radius * 0.35, radius * 0.1, cx, cy, radius * 1.1);
    gradient.addColorStop(0, "rgba(255,255,255,0.98)");
    gradient.addColorStop(0.45, speaking ? "rgba(147,197,253,0.95)" : "rgba(186,230,253,0.95)");
    gradient.addColorStop(1, speaking ? "rgba(37,99,235,0.9)" : "rgba(14,165,233,0.85)");
    context.fillStyle = gradient;
    context.shadowColor = speaking ? "rgba(59,130,246,0.6)" : "rgba(56,189,248,0.5)";
    context.shadowBlur = 30 + level * 50;
    context.fill();
    context.shadowBlur = 0;
    call.current.frame = requestAnimationFrame(draw);
  };
  call.current!.frame = requestAnimationFrame(draw);
}
