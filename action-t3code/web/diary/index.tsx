"use client";

import { useEffect, useState } from "react";
import {
  Button,
  CardTitle,
  ConfigurationEditor,
  Empty,
  InstanceSummary,
  MicrofrontendFrame,
  Notice,
  type MicrofrontendProps,
} from "@plaios/microfrontend";
import type { DiaryDashboard, DiaryMachine, DiaryNote, DiarySnapshot } from "../../src/index.js";

const POLL_MS = 3_000;

const dayFormat = new Intl.DateTimeFormat("it-IT", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
const timeFormat = new Intl.DateTimeFormat("it-IT", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

export default function WorkDiaryPage({ component, data, onSaveConfig }: MicrofrontendProps<DiaryDashboard>) {
  const [snapshot, setSnapshot] = useState<DiarySnapshot | undefined>(data);
  const [failed, setFailed] = useState(false);
  const actions = data?.actions;
  const updating = snapshot?.updating ?? false;

  useEffect(() => setSnapshot(data), [data]);

  async function load(read: () => Promise<DiarySnapshot>): Promise<void> {
    try {
      setSnapshot(await read());
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }

  useEffect(() => {
    if (!updating || !actions) return;

    const timer = setTimeout(() => void load(actions.refresh), POLL_MS);

    return () => clearTimeout(timer);
  }, [updating, snapshot, actions]);

  return (
    <MicrofrontendFrame
      component={component}
      title="Diario di lavoro"
      description="Legge le tue chat di T3 Code e ricorda a che punto è ogni progetto. PLAIOS lo usa quando gli chiedi dei tuoi lavori e nel messaggio della sera."
      actions={actions && (
        <Button variant="outline" disabled={updating} onClick={() => void load(actions.update)}>
          {updating ? "Sto leggendo…" : "Leggi adesso"}
        </Button>
      )}
    >
      <div className="max-w-3xl space-y-12 [overflow-wrap:anywhere]" aria-busy={updating}>
        <Status snapshot={snapshot} failed={failed} />
        {snapshot?.configured ? <Days snapshot={snapshot} /> : null}
        <ConfigurationEditor component={component} onSaveConfig={onSaveConfig} />
        <InstanceSummary component={component} />
      </div>
    </MicrofrontendFrame>
  );
}

function Status({ snapshot, failed }: { snapshot?: DiarySnapshot; failed: boolean }) {
  if (!snapshot) return <Notice>Inserisci qui sotto l’indirizzo e il token di T3 Code per iniziare.</Notice>;

  if (!snapshot.configured) return <Notice>Imposta AGENT_OS_USER_ID nell’host per tenere il diario.</Notice>;

  return (
    <div className="space-y-3">
      {failed ? <Notice tone="error">Non riesco a leggere il diario. Riprova tra poco.</Notice> : null}
      {snapshot.problem ? <Notice tone="warning">L’ultima lettura si è fermata prima della fine. Riprovo da solo alla prossima.</Notice> : null}
      <ul className="space-y-1 text-sm leading-6 text-muted-foreground">
        {snapshot.machines.map((machine) => (
          <li key={machine.name}>
            <span className="font-medium text-foreground">{machine.name}</span>{" "}
            {machineText(machine)}
          </li>
        ))}
      </ul>
    </div>
  );
}

function machineText({ readAt, problem }: DiaryMachine): string {
  const last = readAt ? `letto l’ultima volta ${timeFormat.format(new Date(readAt))}` : "mai letto";

  if (problem === "refused") return `non accetta l’accesso, ${last}. Controlla il token.`;

  if (problem === "unreachable") return `spento o non raggiungibile, ${last}`;

  return last;
}

function Days({ snapshot }: { snapshot: DiarySnapshot }) {
  const days = [...new Set(snapshot.notes.map(({ day }) => day))];

  if (!days.length) {
    return (
      <Empty title={snapshot.updating ? "Sto leggendo le tue chat" : "Ancora nessuna nota"} className="py-0">
        {snapshot.updating
          ? "La prima volta guardo gli ultimi sette giorni e può volerci qualche minuto."
          : "Appena lavori in T3 Code, qui trovi a che punto è ogni progetto."}
      </Empty>
    );
  }

  return days.map((day) => (
    <section key={day}>
      <CardTitle className="first-letter:uppercase">{day === snapshot.today ? "Oggi" : dayFormat.format(new Date(`${day}T00:00:00Z`))}</CardTitle>
      <ul className="mt-1 divide-y">
        {snapshot.notes.filter((note) => note.day === day).map((note) => <Note key={note.project} note={note} />)}
      </ul>
    </section>
  ));
}

function Note({ note }: { note: DiaryNote }) {
  return (
    <li className="space-y-1.5 py-5 text-[15px] leading-6">
      <p className="flex flex-wrap items-baseline justify-between gap-x-6">
        <span className="font-semibold">{note.project}</span>
        <span className="text-sm text-muted-foreground">{note.machines.join(", ")}</span>
      </p>
      <p className="max-w-[65ch]">{note.status}</p>
      {note.next ? <p className="max-w-[65ch] text-muted-foreground">Da fare: {note.next}</p> : null}
      <details>
        <summary className="w-fit rounded-md text-sm font-medium text-muted-foreground hover:text-foreground">
          {note.chats.length === 1 ? "1 chat" : `${note.chats.length} chat`}
        </summary>
        <ul className="mt-1 text-sm leading-6 text-muted-foreground">
          {note.chats.map((title) => <li key={title}>{title}</li>)}
        </ul>
      </details>
    </li>
  );
}
