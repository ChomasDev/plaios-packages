"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  Button,
  cn,
  ConfigurationEditor,
  Label,
  MicrofrontendFrame,
  Notice,
  Select,
  type CallState,
  type MicrofrontendProps,
  type StartCall,
} from "@plaios/microfrontend";
import { MORBIDA } from "@plaios/voice-profile/profile";
import { canPickOutput, VoiceCall } from "./call.js";
import { savedDevices, useDeviceList, useSavedDevices } from "./devices.js";
import { profiles, type VoiceBridge } from "./session.js";

/** The call the host keeps open in its corner window. */
export const startCall: StartCall<VoiceBridge> = ({ component, data, screen, onChange }) => new VoiceCall(data, {
  ...savedDevices(component.instanceId, data),
  apps: screen.apps,
  onWindow: ({ action, app, about }) => action === "open" ? screen.open(app, about) : screen.close(app),
  onAgent: screen.agents && ((request) => request.action === "start" ? screen.agents!.start(request.task) : screen.agents!.show()),
  onChange,
});

/** Settings of the voice, and a place to try it. */
export default function VoiceLiveMicrofrontend({ component, data, onSaveConfig }: MicrofrontendProps<VoiceBridge>) {
  const [state, setState] = useState<CallState>();
  const [error, setError] = useState<string>();
  const call = useRef<VoiceCall>(undefined);
  const list = useDeviceList();
  const { inputId, setInputId, outputId, setOutputId, profile, setProfile } = useSavedDevices(component.instanceId);
  const isCalling = state !== undefined && state.status !== "ended";
  const problem = error ?? state?.error;

  useEffect(() => () => call.current?.end(), []);

  const start = () => {
    if (!data?.configured || isCalling) return;

    setError(undefined);
    call.current = new VoiceCall(data, {
      ...savedDevices(component.instanceId, data),
      onChange: (next) => {
        setState(next);
        if (next.status === "live") list.refresh();
      },
    });
  };

  // The speaker can change during a call; the microphone is picked when it starts.
  const changeSpeaker = (deviceId: string) => {
    setOutputId(deviceId);
    void call.current?.setSpeaker(deviceId).catch(() => setError("Non riesco a usare questo altoparlante."));
  };

  return <MicrofrontendFrame
    component={component}
    title="Voce dal vivo"
    description="Parla con PLAIOS. Il pulsante nell’angolo tiene la chiamata aperta mentre usi il resto, qui scegli come suona e la provi."
    actions={isCalling
      ? <Button variant="outline" onClick={() => call.current?.end()}>{state.status === "connecting" ? "Annulla" : "Chiudi la chiamata"}</Button>
      : <Button disabled={!data?.configured} onClick={start}>Prova la voce</Button>}
  >
    {data?.configured === false ? <Notice tone="warning">Manca la chiave di OpenAI. Scrivila qui sotto, oppure imposta PLAIOS_VOICE_API_KEY o OPENAI_API_KEY.</Notice> : null}
    {data?.personal === false ? <Notice>Finché PLAIOS non sa chi sei, la voce non può usare gli strumenti né i ricordi.</Notice> : null}
    {problem ? <Notice tone="error">{problem}</Notice> : null}

    {state ? <Transcript state={state} /> : null}

    <Section title="Audio" hint="Vale solo per questo browser.">
      <div className="grid gap-x-6 gap-y-4 sm:grid-cols-2">
        <DevicePicker label="Microfono" kind="audioinput" devices={list.devices} value={inputId} onChange={setInputId} disabled={isCalling} />
        {canPickOutput ? <DevicePicker label="Altoparlante" kind="audiooutput" devices={list.devices} value={outputId} onChange={changeSpeaker} /> : null}
        {data?.device ? null : <Field id="voice-live-profile" label="Dispositivo per gli schermi" hint="Dice agli schermi abbinati da dove parli.">
          <Select id="voice-live-profile" value={profile} disabled={isCalling} onChange={(event) => setProfile(event.target.value)}>
            <option value="">Nessuno</option>
            {Object.entries(profiles).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </Select>
        </Field>}
      </div>
      {list.isLocked && !isCalling ? <Button variant="outline" size="sm" className="mt-3" onClick={() => void list.unlock().catch(() => setError("Il browser ha bloccato il microfono."))}>Mostra i nomi dei dispositivi</Button> : null}
      {typeof navigator !== "undefined" && !navigator.mediaDevices ? <Notice className="mt-3">Il microfono funziona solo su HTTPS o su localhost.</Notice> : null}
      <p className="mt-3 text-sm text-muted-foreground">{describe(data)}</p>
    </Section>

    <ConfigurationEditor component={component} onSaveConfig={onSaveConfig} />
  </MicrofrontendFrame>;
}

function describe(data?: VoiceBridge): string {
  if (!data) return "";

  const parts = [
    `Modello ${data.model}`,
    `voce ${data.voice === "custom" ? "personale" : data.voice}`,
    data.profile === MORBIDA && "profilo Morbida",
    data.device && `dispositivo ${data.device}`,
    data.room && `stanza ${data.room}`,
  ];

  return `${parts.filter(Boolean).join(", ")}.`;
}

const SPEAKERS = { user: "Tu", assistant: "PLAIOS", tool: "Strumento" } as const;

function Transcript({ state }: { state: CallState }) {
  return <Section title={state.status === "connecting" ? "Collego la chiamata…" : state.status === "live" ? "Ti ascolto" : "Chiamata finita"}>
    {state.lines.length ? <dl aria-live="polite" className="divide-y">
      {state.lines.map(({ role, text }, index) => <div key={index} className="grid gap-x-6 py-2.5 sm:grid-cols-[96px_minmax(0,1fr)]">
        <dt className="text-sm leading-6 text-muted-foreground">{SPEAKERS[role]}</dt>
        <dd className={cn("text-[15px] leading-6 [overflow-wrap:anywhere]", role === "tool" && "text-muted-foreground")}>{text}</dd>
      </div>)}
    </dl> : <p className="text-[15px] text-muted-foreground">Quello che dite compare qui.</p>}
  </Section>;
}

function Section({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return <section>
    <h2 className="text-lg font-semibold tracking-[-0.015em]">{title}</h2>
    {hint ? <p className="mt-0.5 text-sm text-muted-foreground">{hint}</p> : null}
    <div className="mt-3">{children}</div>
  </section>;
}

function Field({ id, label, hint, children }: { id: string; label: string; hint?: string; children: ReactNode }) {
  return <div className="grid content-start gap-1.5">
    <Label htmlFor={id}>{label}</Label>
    {children}
    {hint ? <p className="text-sm text-muted-foreground">{hint}</p> : null}
  </div>;
}

function DevicePicker({ label, kind, devices, value, onChange, disabled }: {
  label: string;
  kind: MediaDeviceKind;
  devices: readonly MediaDeviceInfo[];
  value: string;
  onChange(deviceId: string): void;
  disabled?: boolean;
}) {
  // Chrome also lists "default" and "communications" aliases, which the first choice already covers.
  const options = devices.filter((device) => device.kind === kind && !["default", "communications", ""].includes(device.deviceId));
  const id = `voice-live-${kind}`;

  return <Field id={id} label={label}>
    <Select id={id} value={options.some(({ deviceId }) => deviceId === value) ? value : ""} disabled={disabled} onChange={(event) => onChange(event.target.value)}>
      <option value="">Quello del sistema</option>
      {options.map((device, index) => <option key={device.deviceId} value={device.deviceId}>{device.label || `${label} ${index + 1}`}</option>)}
    </Select>
  </Field>;
}
