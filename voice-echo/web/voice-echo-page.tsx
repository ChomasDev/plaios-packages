"use client";

import { useEffect, useState } from "react";
import {
  Button,
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  ConfigurationEditor,
  Facts,
  InstanceSummary,
  MicrofrontendFrame,
  Notice,
  Switch,
  type MicrofrontendProps,
} from "@plaios/microfrontend";
import type { VoiceEchoStatus } from "../src/voice-echo.js";
import { toIdList, toggleId } from "./permissions.js";

export interface VoiceEchoData {
  status(): Promise<VoiceEchoStatus>;
  enrol(): Promise<{ error?: string }>;
  cancelEnrolment(): Promise<object>;
  deleteProfile(): Promise<object>;
}

const REFRESH_MS = 3_000;
const ENROLMENT_REFRESH_MS = 1_000;
const ENROLMENT_SECONDS = 20;
const COLUMNS = "grid gap-x-8 gap-y-5 md:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]";

export function VoiceEchoPage({ component, data, onSaveConfig }: MicrofrontendProps<VoiceEchoData>) {
  const status = useVoiceEchoStatus(data);

  return (
    <MicrofrontendFrame
      component={component}
      title="Voice Echo"
      description="Parla con PLAIOS da un Amazon Echo. La tua voce usa gli strumenti che scegli per te, le altre quelli per gli ospiti."
    >
      <div className="space-y-10">
        <EchoConnection status={status} isRunning={Boolean(data)} />
        {status && data ? <VoiceProfile status={status} data={data} /> : null}
        {status ? (
          <Permissions
            key={`${status.ownerCapabilities.join()}|${status.guestCapabilities.join()}`}
            status={status}
            onSave={onSaveConfig && ((permissions) => onSaveConfig({ ...component.config, ...permissions }))}
          />
        ) : null}
        <ConfigurationEditor component={component} onSaveConfig={onSaveConfig} />
        <InstanceSummary component={component} />
      </div>
    </MicrofrontendFrame>
  );
}

export function useVoiceEchoStatus(data?: VoiceEchoData): VoiceEchoStatus | undefined {
  const [status, setStatus] = useState<VoiceEchoStatus>();
  const isEnrolling = Boolean(status && status.enrolment !== "off");

  useEffect(() => {
    if (!data?.status) return;

    let isAlive = true;
    const refresh = () => data.status()
      .then((next) => { if (isAlive) setStatus(next); })
      .catch(() => undefined);
    void refresh();
    const timer = setInterval(refresh, isEnrolling ? ENROLMENT_REFRESH_MS : REFRESH_MS);

    return () => {
      isAlive = false;
      clearInterval(timer);
    };
  }, [data, isEnrolling]);

  return status;
}

export function EchoConnection({ status, isRunning }: { status?: VoiceEchoStatus; isRunning: boolean }) {
  const isConnected = status?.connection === "connected";
  const { title, text } = describe(status, isRunning);

  return (
    <section className={COLUMNS}>
      <div className="space-y-1">
        <CardTitle className="flex items-center gap-2.5">
          <span
            aria-hidden="true"
            className={`size-2 shrink-0 rounded-full ${isConnected ? "bg-success" : status ? "bg-warning" : "bg-input"}`}
          />
          {title}
        </CardTitle>
        <CardDescription>{text}</CardDescription>
        {status?.lastError ? <Notice tone="error">{status.lastError}</Notice> : null}
      </div>
      {status ? (
        <Facts
          items={[
            { label: "Indirizzo", value: status.host },
            ...(status.device ? [{ label: "Dispositivo", value: status.device }] : []),
            ...(status.room ? [{ label: "Stanza", value: status.room }] : []),
            { label: "Conversazione", value: status.isTalking ? "In corso" : "Nessuna" },
            { label: "Oggi", value: `${status.minutesToday.toLocaleString("it-IT")} di ${status.dailyMinutes} minuti` },
          ]}
        />
      ) : null}
    </section>
  );
}

function describe(status: VoiceEchoStatus | undefined, isRunning: boolean) {
  if (!isRunning) {
    return {
      title: "Non attivo",
      text: "Installa echo-dot-assist sull’Echo, poi scrivi il suo indirizzo IP nelle impostazioni dell’ingresso.",
    };
  }

  if (!status) return { title: "Controllo in corso", text: "Leggo lo stato dell’Echo." };

  if (status.connection === "connected") {
    return { title: "Collegato", text: "Di’ la parola di attivazione e parla con PLAIOS." };
  }

  return {
    title: "Connessione in corso",
    text: "PLAIOS riprova da solo. Se continua, controlla che l’Echo sia acceso e che l’indirizzo sia giusto.",
  };
}

function VoiceProfile({ status, data }: { status: VoiceEchoStatus; data: VoiceEchoData }) {
  const [error, setError] = useState<string>();
  const isRecording = status.enrolment !== "off";

  function run(action: () => Promise<{ error?: string }>) {
    action().then(
      (result) => setError(result.error),
      (reason: unknown) => setError(reason instanceof Error ? reason.message : String(reason)),
    );
  }

  function deleteProfile() {
    if (window.confirm("Eliminare la tua voce? Finché non la registri di nuovo, PLAIOS ti tratta come un ospite.")) {
      run(data.deleteProfile);
    }
  }

  return (
    <section className={COLUMNS}>
      <div className="space-y-4">
        <div className="space-y-1">
          <CardTitle>La tua voce</CardTitle>
          <CardDescription>
            {status.enrolledAt
              ? "Sul server resta solo l’impronta della voce. Le frasi sotto i due secondi circa valgono come ospite."
              : "Finché non la registri, chiunque parla è un ospite, anche tu."}
          </CardDescription>
        </div>
        <VoiceProblem status={status} />
        <EnrolmentProgress status={status} />
        <div className="flex flex-wrap gap-2">
          {isRecording ? (
            <Button variant="outline" onClick={() => run(data.cancelEnrolment)}>Annulla</Button>
          ) : (
            <Button
              variant={status.enrolledAt ? "outline" : "default"}
              disabled={status.recognition !== "ready"}
              onClick={() => run(data.enrol)}
            >
              {status.enrolledAt ? "Registra di nuovo" : "Registra la mia voce"}
            </Button>
          )}
          {status.enrolledAt ? <Button variant="ghost" onClick={deleteProfile}>Elimina</Button> : null}
        </div>
        {error ? <Notice tone="error">{error}</Notice> : null}
      </div>
      <Facts
        items={[
          { label: "Registrata", value: status.enrolledAt ? localDate(status.enrolledAt) : "No" },
          { label: "Ultima voce sentita", value: lastVoice(status) },
          { label: "Somiglianza minima", value: percent(status.threshold) },
        ]}
      />
    </section>
  );
}

function VoiceProblem({ status }: { status: VoiceEchoStatus }) {
  if (!status.ownerConfigured) {
    return <Notice tone="warning">Imposta AGENT_OS_USER_ID sul server. Fino ad allora ogni voce è un ospite.</Notice>;
  }

  if (status.recognition === "loading") {
    return <Notice>Preparo il riconoscimento della voce. Scarico 29 MB, solo la prima volta.</Notice>;
  }

  if (status.recognition === "failed") {
    return <Notice tone="error">Il riconoscimento della voce non funziona: tutti sono ospiti.</Notice>;
  }

  return null;
}

function EnrolmentProgress({ status }: { status: VoiceEchoStatus }) {
  if (status.enrolment === "waiting") {
    return (
      <Notice>
        Di’ la parola di attivazione, poi parla normalmente da dove stai di solito. Nella stanza deve parlare solo la tua voce.
      </Notice>
    );
  }

  if (status.enrolment === "recording") {
    const seconds = Math.min(ENROLMENT_SECONDS, Math.floor(status.enrolmentSeconds));

    return (
      <div className="space-y-2">
        <p role="status" className="text-[15px] leading-6">Continua a parlare: {seconds} di {ENROLMENT_SECONDS} secondi.</p>
        <div aria-hidden="true" className="h-1.5 overflow-hidden rounded-full bg-secondary">
          <div className="h-full rounded-full bg-primary" style={{ width: `${(seconds / ENROLMENT_SECONDS) * 100}%` }} />
        </div>
      </div>
    );
  }

  return null;
}

function Permissions({ status, onSave }: {
  status: VoiceEchoStatus;
  onSave?: (permissions: { ownerCapabilities: string; guestCapabilities: string }) => void | Promise<void>;
}) {
  const [owner, setOwner] = useState(status.ownerCapabilities);
  const [guest, setGuest] = useState(status.guestCapabilities);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string>();
  const hasAll = owner.includes("*");
  const isChanged = toIdList(owner) !== toIdList(status.ownerCapabilities) || toIdList(guest) !== toIdList(status.guestCapabilities);

  async function save(): Promise<void> {
    setError(undefined);
    setIsSaving(true);

    try {
      await onSave?.({ ownerCapabilities: toIdList(owner), guestCapabilities: toIdList(guest) });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Chi può usare cosa</CardTitle>
        <CardDescription className="max-w-[65ch]">
          Una registrazione o una voce clonata può passare per la tua: pensaci prima di darle strumenti che eseguono comandi.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <div className="flex items-center justify-between gap-6 border-b py-3">
          <label htmlFor="voice-owner-all" className="text-[15px] leading-6">
            La mia voce usa ogni strumento, anche quelli aggiunti dopo
          </label>
          <Switch
            id="voice-owner-all"
            checked={hasAll}
            onChange={() => setOwner(hasAll ? status.capabilities.map(({ id }) => id) : ["*"])}
          />
        </div>
        <div className="max-h-[28rem] overflow-y-auto border-b">
          <table className="w-full text-left text-sm">
            <thead className="sticky top-0 z-10 bg-background text-muted-foreground">
              <tr>
                <th scope="col" className="py-2.5 pr-3 font-medium">Strumento</th>
                {hasAll ? null : <th scope="col" className="w-16 py-2.5 text-center font-medium">Io</th>}
                <th scope="col" className="w-16 py-2.5 text-center font-medium">Ospiti</th>
              </tr>
            </thead>
            <tbody className="divide-y border-t">
              {status.capabilities.map(({ id, description, ownerOnly }) => (
                <tr key={id}>
                  <td className="py-2.5 pr-3">
                    <span className="font-medium [overflow-wrap:anywhere]">{id}</span>
                    <p className="line-clamp-2 text-muted-foreground">{description}</p>
                  </td>
                  {hasAll ? null : (
                    <Check label={`${id} per me`} checked={owner.includes(id)} onChange={() => setOwner(toggleId(owner, id))} />
                  )}
                  <Check
                    label={`${id} per gli ospiti`}
                    checked={!ownerOnly && (guest.includes("*") || guest.includes(id))}
                    disabled={ownerOnly || guest.includes("*")}
                    onChange={() => setGuest(toggleId(guest, id))}
                  />
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="max-w-[75ch] pt-4 text-sm leading-6 text-muted-foreground">
          Solo la tua voce può usare uno schermo abbinato. Gli ospiti non toccano mai questi dispositivi di Home Assistant:{" "}
          {status.guestBlockedDomains.join(", ") || "nessuno bloccato"}. Attenzione a <code className="font-mono text-[13px]">home-assistant.jev</code>:
          accetta testo libero e aggira questo blocco.
        </p>
      </CardContent>
      {isChanged || error ? (
        <CardFooter className="flex-wrap gap-3">
          <Button disabled={!onSave || isSaving} onClick={save}>{isSaving ? "Salvataggio…" : "Salva permessi"}</Button>
          {error ? <Notice tone="error">{error}</Notice> : null}
        </CardFooter>
      ) : null}
    </Card>
  );
}

function Check({ label, checked, disabled, onChange }: { label: string; checked: boolean; disabled?: boolean; onChange(): void }) {
  return (
    <td className="text-center">
      <label className="inline-grid size-10 cursor-pointer place-items-center has-disabled:cursor-not-allowed">
        <input
          type="checkbox"
          aria-label={label}
          className="size-[18px] accent-primary dark:scheme-dark"
          checked={checked}
          disabled={disabled}
          onChange={onChange}
        />
      </label>
    </td>
  );
}

function lastVoice({ lastVoice: heard }: VoiceEchoStatus): string {
  if (!heard) return "Nessuna";

  return `${heard.isOwner ? "Tu" : "Ospite"}, ${heard.score === undefined ? "frase troppo corta" : percent(heard.score)}`;
}

function percent(value: number): string {
  return value.toLocaleString("it-IT", { style: "percent" });
}

function localDate(iso: string): string {
  return new Date(iso).toLocaleDateString("it-IT", { dateStyle: "long" });
}
