"use client";

import { useId, useState } from "react";
import {
  Button,
  Empty,
  InstanceSummary,
  Label,
  MicrofrontendFrame,
  Notice,
  Switch,
  type MicrofrontendProps,
} from "@plaios/microfrontend";
import type { Activity, Delivery, EventsDashboard } from "../../src/activity.js";

const timeOnly = new Intl.DateTimeFormat("it-IT", { timeStyle: "medium" });
const dateTime = new Intl.DateTimeFormat("it-IT", { dateStyle: "medium", timeStyle: "medium" });

export default function LocalEventsPage({ component, data }: MicrofrontendProps<EventsDashboard>) {
  const [update, setUpdate] = useState<{ from: EventsDashboard; activity: Activity }>();
  const [refreshing, setRefreshing] = useState(false);
  const [failedRefresh, setFailedRefresh] = useState(false);
  const [failuresOnly, setFailuresOnly] = useState(false);
  const filterId = useId();

  // A new bridge response can belong to a different runtime or owner.
  const activity = update && update.from === data ? update.activity : data;
  const rows = activity?.recent.filter((row) => !failuresOnly || row.failed > 0) ?? [];

  async function refresh() {
    if (!data || refreshing) return;

    setRefreshing(true);
    setFailedRefresh(false);

    try {
      setUpdate({ from: data, activity: await data.queries.refresh() });
    } catch {
      setFailedRefresh(true);
    } finally {
      setRefreshing(false);
    }
  }

  return (
    <MicrofrontendFrame
      component={component}
      title="Eventi locali"
      description="I messaggi che i componenti si scambiano. Il registro si azzera quando PLAIOS si riavvia."
    >
      <div className="space-y-10">
        {!activity ? (
          <Notice role="status">Attività non disponibile. Verifica che il servizio degli eventi locali sia attivo.</Notice>
        ) : (
          <section aria-label="Registro degli eventi" className="min-w-0">
            <div className="flex flex-wrap items-center justify-between gap-3 pb-2">
              <p className="text-sm text-muted-foreground" aria-live="polite">{summary(activity)}</p>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                <span className="flex items-center gap-2.5">
                  <Label htmlFor={filterId}>Mostra solo gli errori</Label>
                  <Switch id={filterId} checked={failuresOnly} onChange={setFailuresOnly} />
                </span>
                <Button variant="ghost" disabled={refreshing} onClick={() => void refresh()}>
                  {refreshing ? "Aggiornamento…" : "Aggiorna"}
                </Button>
              </div>
            </div>
            {failedRefresh ? (
              <Notice tone="error">Non ho potuto aggiornare il registro. Controlla la connessione e riprova.</Notice>
            ) : null}
            {rows.length ? (
              <ol className="divide-y" aria-label="Eventi dal più recente">
                {rows.map((row) => <EventRow key={row.id} row={row} />)}
              </ol>
            ) : (
              <Empty title={failuresOnly ? "Nessun errore" : "Nessun evento"}>
                {failuresOnly
                  ? "Tutti gli eventi recenti sono arrivati a destinazione."
                  : "Gli eventi compaiono qui quando i componenti lavorano. Poi scegli “Aggiorna”."}
              </Empty>
            )}
          </section>
        )}
        <InstanceSummary component={component} />
      </div>
    </MicrofrontendFrame>
  );
}

function EventRow({ row }: { row: Delivery }) {
  return (
    <li className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-0.5 py-3">
      <div className="min-w-0 [overflow-wrap:anywhere]">
        <code className="font-mono text-sm font-medium">{row.type}</code>
        <span className="ml-3 text-sm text-muted-foreground">da {row.source}</span>
      </div>
      <p className="text-sm text-muted-foreground">
        <span className={row.failed ? "font-medium text-destructive" : undefined}>{outcome(row)}</span>
        <time className="ml-4" dateTime={row.at} title={dateTime.format(new Date(row.at))}>
          {formatTime(row.at)}
        </time>
      </p>
    </li>
  );
}

function summary({ published, delivered, failed }: Activity): string {
  const parts = [
    count(published, "evento", "eventi"),
    count(delivered, "consegna riuscita", "consegne riuscite"),
    failed ? count(failed, "errore", "errori") : "nessun errore",
  ];

  return parts.join(", ");
}

function outcome({ delivered, failed, pending }: Delivery): string {
  const counts = [
    delivered && count(delivered, "consegna", "consegne"),
    failed && count(failed, "errore", "errori"),
    pending && `${pending} in attesa`,
  ];

  return counts.filter(Boolean).join(", ") || "Nessun destinatario";
}

function count(value: number, one: string, many: string): string {
  return `${value} ${value === 1 ? one : many}`;
}

function formatTime(value: string): string {
  const date = new Date(value);
  const isToday = date.toDateString() === new Date().toDateString();

  return (isToday ? timeOnly : dateTime).format(date);
}
