"use client";

import { useEffect, useState } from "react";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  ConfigurationEditor,
  Input,
  InstanceSummary,
  MicrofrontendFrame,
  type MicrofrontendProps,
} from "@plaios/microfrontend";

interface RecentMessage {
  at: string;
  from: string;
  name?: string;
  handling: "agent" | "guest" | "ignored" | "rate-limited";
  preview: string;
}

interface WhatsappStatus {
  state: "idle" | "connecting" | "qr" | "open" | "logged-out" | "closed";
  me?: string;
  qr?: string;
  lastError?: string;
  owner: string;
  guests: "off" | "allowlist" | "everyone";
  guestNumbers: string[];
  contacted: string[];
  notifyOwner: boolean;
  recent: RecentMessage[];
}

export interface WhatsappData extends WhatsappStatus {
  actions: {
    status(): Promise<WhatsappStatus>;
    pairingCode(phone: string): Promise<{ code?: string; error?: string }>;
    logout(): Promise<{ ok: boolean }>;
  };
}

const STATE_LABEL: Record<WhatsappStatus["state"], string> = {
  idle: "Non avviato",
  connecting: "Connessione in corso",
  qr: "In attesa",
  open: "Collegato",
  "logged-out": "Scollegato",
  closed: "Riconnessione",
};

const HANDLING_LABEL: Record<RecentMessage["handling"], string> = {
  agent: "proprietario",
  guest: "ospite",
  ignored: "senza risposta",
  "rate-limited": "limite raggiunto",
};

const GUEST_LABEL: Record<WhatsappStatus["guests"], string> = {
  off: "Solo tu ricevi risposte.",
  allowlist: "Possono scrivere come ospiti i numeri consentiti e le persone a cui hai scritto.",
  everyone: "Chiunque può scrivere come ospite.",
};

export function WhatsappPage({ component, data, onSaveConfig }: MicrofrontendProps<WhatsappData>) {
  const [status, setStatus] = useState<WhatsappStatus | undefined>(data);
  const [logoutFailed, setLogoutFailed] = useState(false);

  useEffect(() => {
    setStatus(data);
    setLogoutFailed(false);
  }, [data]);

  // A slow poll must never overwrite a later state or bring back a stale QR.
  useEffect(() => {
    if (!data?.actions) return;

    let alive = true;
    let pending = false;
    const refresh = async () => {
      if (pending) return;

      pending = true;
      try {
        const next = await data.actions.status();
        if (alive) setStatus(next);
      } catch {
        if (alive) setStatus(undefined);
      } finally {
        pending = false;
      }
    };
    const timer = setInterval(refresh, status?.state === "open" ? 10_000 : 2_000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [data, status?.state]);

  const state = status?.state ?? "idle";
  async function unlink() {
    if (!data?.actions) return;

    setLogoutFailed(false);
    const result = await data.actions.logout().catch(() => ({ ok: false }));
    setLogoutFailed(!result.ok);
  }

  return (
    <MicrofrontendFrame
      component={component}
      title="WhatsApp"
      description="Collega il numero dedicato a PLAIOS. Il tuo numero personale identifica il proprietario. Gli ospiti hanno accesso limitato."
    >
      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_340px]">
        <ConfigurationEditor component={component} onSaveConfig={onSaveConfig} />
        <div className="space-y-5">
          <Card>
            <CardHeader>
              <div className="flex items-center justify-between gap-3">
                <CardTitle>Dispositivo</CardTitle>
                <Badge variant={state === "open" ? "success" : "outline"}>{STATE_LABEL[state]}</Badge>
              </div>
              <CardDescription>
                {state === "open"
                  ? `Collegato come ${status?.me ?? "numero dedicato"}.`
                  : "Sul telefono dedicato apri WhatsApp › Dispositivi collegati › Collega un dispositivo. Poi scansiona il codice QR."}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4 text-sm">
              {status?.qr && state === "qr" ? (
                <img src={status.qr} alt="Codice QR per collegare WhatsApp" className="mx-auto w-64 rounded-md bg-white p-2" />
              ) : null}
              {state === "qr" && data?.actions ? <PairDevice actions={data.actions} /> : null}
              {state === "open" ? (
                <div className="space-y-2">
                  <Button variant="outline" disabled={!data?.actions} onClick={unlink}>Scollega</Button>
                  {logoutFailed ? <p role="alert">Non ho potuto confermare la disconnessione. Verifica dal telefono.</p> : null}
                </div>
              ) : null}
              {status?.lastError ? <p className="text-xs text-muted-foreground">{status.lastError}</p> : null}
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Chi riceve risposte</CardTitle>
              <CardDescription>{status ? GUEST_LABEL[status.guests] : "Servizio non attivo."}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-2 text-sm">
              <Row label="Proprietario" value={status?.owner ?? "—"} />
              <Row label="Numeri consentiti" value={status?.guestNumbers.join(", ") || "—"} />
              <Row label="Contatti a cui hai scritto" value={status?.contacted.join(", ") || "—"} />
              <Row label="Inoltro al proprietario" value={status?.notifyOwner ? "sì" : "no"} />
            </CardContent>
          </Card>
          <InstanceSummary component={component} />
        </div>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Messaggi recenti</CardTitle>
          <CardDescription>Dall’ultimo avvio, dal più recente.</CardDescription>
        </CardHeader>
        <CardContent>
          {!status?.recent.length ? (
            <div className="grid min-h-32 place-items-center rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
              Nessun messaggio WhatsApp.
            </div>
          ) : (
            <div className="divide-y rounded-lg border">
              {status.recent.map((message) => (
                <article key={`${message.at}-${message.from}`} className="space-y-1 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <code className="min-w-0 [overflow-wrap:anywhere] text-xs font-semibold">{message.name ? `${message.name} · ${message.from}` : message.from}</code>
                    <Badge variant={message.handling === "agent" ? "success" : "outline"}>{HANDLING_LABEL[message.handling]}</Badge>
                  </div>
                  <p className="whitespace-pre-wrap [overflow-wrap:anywhere] text-sm leading-6">{message.preview}</p>
                  <time className="text-xs text-muted-foreground">{message.at}</time>
                </article>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </MicrofrontendFrame>
  );
}

function PairDevice({ actions }: { actions: WhatsappData["actions"] }) {
  const [phone, setPhone] = useState("");
  const [pairing, setPairing] = useState<{ code?: string; error?: string }>();
  const [pending, setPending] = useState(false);

  async function requestCode() {
    if (pending || !phone.trim()) return;

    setPending(true);
    setPairing(undefined);
    try {
      setPairing(await actions.pairingCode(phone));
    } catch {
      setPairing({ error: "Collegamento non disponibile. Ricarica la pagina." });
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="space-y-2">
      <p className="text-muted-foreground">Per ricevere un codice, inserisci il numero dedicato a PLAIOS.</p>
      <div className="flex flex-wrap gap-2">
        <Input
          aria-label="Numero dedicato a PLAIOS"
          autoComplete="off"
          inputMode="tel"
          disabled={pending}
          value={phone}
          onChange={(event) => {
            setPairing(undefined);
            setPhone(event.target.value);
          }}
          placeholder="+39 333 1234567"
        />
        <Button variant="outline" disabled={pending || !phone.trim()} onClick={requestCode}>
          {pending ? "Attendi…" : "Ottieni codice"}
        </Button>
      </div>
      {pairing?.code ? <p role="status" className="font-mono text-lg tracking-widest">{pairing.code}</p> : null}
      {pairing?.error ? <p role="alert" className="text-destructive">{pairing.error}</p> : null}
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-start justify-between gap-4">
      <span className="text-muted-foreground">{label}</span>
      <span className="min-w-0 text-right font-mono text-xs [overflow-wrap:anywhere]">{value}</span>
    </div>
  );
}
