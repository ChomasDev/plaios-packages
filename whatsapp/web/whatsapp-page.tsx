"use client";

import { useEffect, useId, useState } from "react";
import {
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  ConfigurationEditor,
  Empty,
  Facts,
  Input,
  InstanceSummary,
  Label,
  MicrofrontendFrame,
  Notice,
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

const STATE: Record<WhatsappStatus["state"], { title: string; text: string }> = {
  idle: { title: "Non avviato", text: "Il collegamento parte insieme all’ingresso WhatsApp." },
  connecting: { title: "Connessione in corso", text: "Tra qualche secondo compare il codice QR, se serve collegare il telefono." },
  qr: { title: "Collega il telefono", text: "Usa il telefono con il numero dedicato a PLAIOS, non quello personale." },
  open: { title: "Collegato", text: "Scrivi dal tuo numero personale a quello dedicato: PLAIOS risponde nella stessa chat." },
  "logged-out": { title: "Scollegato", text: "Il telefono ha chiuso il collegamento. Attendi un nuovo codice QR." },
  closed: { title: "Riconnessione in corso", text: "PLAIOS riprova da solo. Controlla che il telefono sia acceso e in rete." },
};

const INACTIVE = {
  title: "Non attivo",
  text: "Scrivi nelle impostazioni il tuo numero personale con il prefisso, poi attiva l’ingresso WhatsApp per vedere il codice QR.",
};

const HANDLING: Record<RecentMessage["handling"], string> = {
  agent: "Tu",
  guest: "Ospite",
  ignored: "Senza risposta",
  "rate-limited": "Limite raggiunto",
};

const GUESTS: Record<WhatsappStatus["guests"], string> = {
  off: "Solo tu ricevi risposte.",
  allowlist: "Oltre a te, possono scrivere come ospiti i numeri consentiti e le persone a cui hai scritto.",
  everyone: "Chiunque può scrivere come ospite, con accesso limitato.",
};

const COLUMNS = "grid gap-x-8 gap-y-5 md:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]";

export function WhatsappPage({ component, data, onSaveConfig }: MicrofrontendProps<WhatsappData>) {
  const [status, setStatus] = useState<WhatsappStatus | undefined>(data);

  useEffect(() => setStatus(data), [data]);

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

  return (
    <MicrofrontendFrame
      component={component}
      title="WhatsApp"
      description="PLAIOS usa un numero tutto suo. Il tuo numero personale gli dice che sei tu."
    >
      <div className="space-y-10">
        <Device status={status} actions={data?.actions} />
        {status && (status.state === "open" || status.recent.length) ? <Recent messages={status.recent} /> : null}
        {status ? <People status={status} /> : null}
        <ConfigurationEditor component={component} onSaveConfig={onSaveConfig} />
        <InstanceSummary component={component} />
      </div>
    </MicrofrontendFrame>
  );
}

function Device({ status, actions }: { status?: WhatsappStatus; actions?: WhatsappData["actions"] }) {
  const isOpen = status?.state === "open";
  const { title, text } = status ? STATE[status.state] : INACTIVE;

  return (
    <section className={COLUMNS}>
      <div className="space-y-5">
        <div className="space-y-1">
          <CardTitle className="flex items-center gap-2.5">
            <span
              aria-hidden="true"
              className={`size-2 shrink-0 rounded-full ${isOpen ? "bg-success" : status ? "bg-warning" : "bg-input"}`}
            />
            {title}
          </CardTitle>
          <CardDescription>{text}</CardDescription>
        </div>
        {status?.lastError ? <Notice tone="warning">{status.lastError}</Notice> : null}
        {status?.state === "qr" ? (
          <ol className="list-decimal space-y-1.5 pl-5 text-[15px] leading-6 marker:text-muted-foreground marker:[font-variant-numeric:normal]">
            <li>Apri WhatsApp e vai su Dispositivi collegati.</li>
            <li>Tocca Collega un dispositivo.</li>
            <li>Inquadra il codice QR.</li>
          </ol>
        ) : null}
        {status?.state === "qr" && actions ? <PairDevice actions={actions} /> : null}
      </div>
      {status?.state === "qr" && status.qr ? (
        <img
          src={status.qr}
          alt="Codice QR per collegare WhatsApp"
          className="w-full max-w-72 rounded-2xl bg-white p-3 md:justify-self-end"
        />
      ) : null}
      {isOpen ? <Linked me={status.me} actions={actions} /> : null}
    </section>
  );
}

function Linked({ me, actions }: { me?: string; actions?: WhatsappData["actions"] }) {
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);

  async function unlink() {
    if (!actions) return;

    if (!window.confirm("Scollegare WhatsApp? PLAIOS smette di ricevere e inviare messaggi finché non colleghi di nuovo il telefono.")) return;

    setFailed(false);
    setPending(true);
    const result = await actions.logout().catch(() => ({ ok: false }));
    setPending(false);
    setFailed(!result.ok);
  }

  return (
    <div className="space-y-4">
      <Facts items={[{ label: "Numero dedicato", value: me ?? "Collegato" }]} />
      <Button variant="outline" disabled={!actions || pending} onClick={unlink}>
        {pending ? "Scollegamento…" : "Scollega"}
      </Button>
      {failed ? <Notice tone="error">Non ho potuto confermare la disconnessione. Verifica dal telefono.</Notice> : null}
    </div>
  );
}

function PairDevice({ actions }: { actions: WhatsappData["actions"] }) {
  const id = useId();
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
    <form
      className="space-y-2"
      onSubmit={(event) => {
        event.preventDefault();
        void requestCode();
      }}
    >
      <Label htmlFor={id} className="block">Non puoi inquadrare il QR? Scrivi il numero dedicato a PLAIOS</Label>
      <div className="flex flex-wrap gap-2">
        <Input
          id={id}
          autoComplete="off"
          inputMode="tel"
          disabled={pending}
          value={phone}
          onChange={(event) => {
            setPairing(undefined);
            setPhone(event.target.value);
          }}
          placeholder="+39 333 1234567"
          className="max-w-56 flex-1"
        />
        <Button type="submit" variant="outline" className="h-10" disabled={pending || !phone.trim()}>
          {pending ? "Attendi…" : "Ottieni codice"}
        </Button>
      </div>
      {pairing?.code ? (
        <p role="status" className="text-[15px] leading-6">
          Scrivi questo codice sul telefono: <strong className="font-mono text-lg whitespace-nowrap">{pairing.code}</strong>
        </p>
      ) : null}
      {pairing?.error ? <Notice tone="error">{pairing.error}</Notice> : null}
    </form>
  );
}

function Recent({ messages }: { messages: RecentMessage[] }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Messaggi recenti</CardTitle>
      </CardHeader>
      <CardContent>
        {messages.length ? (
          <ul className="divide-y">
            {messages.map((message) => (
              <li key={`${message.at}-${message.from}`} className="space-y-1 py-3 first:pt-0">
                <div className="flex flex-wrap items-baseline justify-between gap-x-6">
                  <span className="min-w-0 text-[15px] font-medium [overflow-wrap:anywhere]">
                    {message.name ?? message.from}
                    {message.name ? <span className="ml-2 text-sm font-normal text-muted-foreground">{message.from}</span> : null}
                  </span>
                  <span className="text-sm text-muted-foreground">
                    {HANDLING[message.handling]}, <time dateTime={message.at}>{localTime(message.at)}</time>
                  </span>
                </div>
                <p className="max-w-[75ch] text-[15px] leading-6 whitespace-pre-wrap text-muted-foreground [overflow-wrap:anywhere]">
                  {message.preview}
                </p>
              </li>
            ))}
          </ul>
        ) : (
          <Empty title="Ancora nessun messaggio" className="py-0">Qui vedi i messaggi arrivati dall’ultimo avvio.</Empty>
        )}
      </CardContent>
    </Card>
  );
}

function People({ status }: { status: WhatsappStatus }) {
  return (
    <section className={COLUMNS}>
      <div className="space-y-1">
        <CardTitle>Chi riceve risposte</CardTitle>
        <CardDescription>{GUESTS[status.guests]}</CardDescription>
      </div>
      <Facts
        items={[
          { label: "Tu", value: status.owner },
          { label: "Numeri consentiti", value: status.guestNumbers.join(", ") || "Nessuno" },
          { label: "Persone a cui hai scritto", value: status.contacted.join(", ") || "Nessuna" },
          { label: "Ti inoltro i messaggi degli altri", value: status.notifyOwner ? "Sì" : "No" },
        ]}
      />
    </section>
  );
}

function localTime(iso: string) {
  return new Date(iso).toLocaleString("it-IT", { dateStyle: "medium", timeStyle: "short" });
}
