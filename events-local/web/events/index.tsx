"use client";

import { useState } from "react";
import { Button, MicrofrontendFrame, type MicrofrontendProps } from "@plaios/microfrontend";
import type { Activity, Delivery, EventsDashboard } from "../../src/activity.js";

const dateTime = new Intl.DateTimeFormat("it-IT", { dateStyle: "medium", timeStyle: "medium" });

function outcome({ delivered, failed, pending }: Delivery) {
  const counts = [
    delivered && `${delivered} ${delivered === 1 ? "consegna" : "consegne"}`,
    failed && `${failed} ${failed === 1 ? "errore" : "errori"}`,
    pending && `${pending} in attesa`,
  ];

  return counts.filter(Boolean).join(", ") || "Nessun destinatario";
}

export default function LocalEventsPage({ component, data }: MicrofrontendProps<EventsDashboard>) {
  const [update, setUpdate] = useState<{ from: EventsDashboard; activity: Activity }>();
  const [refreshing, setRefreshing] = useState(false);
  const [failedRefresh, setFailedRefresh] = useState(false);
  const [failuresOnly, setFailuresOnly] = useState(false);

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
      description="Un evento può raggiungere più destinatari. Al riavvio dell’host, il registro e i conteggi si azzerano."
    >
      {!activity ? (
        <p role="status">Attività non disponibile. Verifica che il servizio degli eventi locali sia attivo.</p>
      ) : (
        <section aria-label="Registro degli eventi" className="min-w-0 max-w-5xl wrap-anywhere">
          <div className="flex flex-wrap items-center justify-between gap-5">
            <dl className="flex flex-wrap gap-x-8 gap-y-3" aria-live="polite">
              <Count label="Eventi pubblicati" value={activity.published} />
              <Count label="Consegne riuscite" value={activity.delivered} />
              <Count label="Consegne non riuscite" value={activity.failed} />
            </dl>
            <Button variant="outline" disabled={refreshing} onClick={refresh}>
              {refreshing ? "Aggiornamento…" : "Aggiorna"}
            </Button>
          </div>
          {failedRefresh && (
            <p className="mt-4 text-sm text-destructive" role="alert">
              Non ho potuto aggiornare il registro. Controlla la connessione e riprova.
            </p>
          )}
          <div className="mt-8 flex flex-wrap items-center justify-between gap-3 border-b pb-3">
            <h2 className="font-semibold">Eventi recenti</h2>
            <label className="flex cursor-pointer items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={failuresOnly}
                onChange={(event) => setFailuresOnly(event.target.checked)}
              />
              Mostra solo gli errori
            </label>
          </div>
          {rows.length === 0 ? (
            <p className="py-6 text-sm text-muted-foreground" role="status">
              {failuresOnly
                ? "Nessun errore di consegna tra gli eventi recenti."
                : "Nessun evento. Aggiorna il registro dopo la pubblicazione di un evento."}
            </p>
          ) : (
            <ol className="divide-y" aria-label="Eventi dal più recente">
              {rows.map((row) => (
                <li
                  key={row.id}
                  className="grid min-w-0 grid-cols-[minmax(0,1fr)] items-baseline gap-1 py-4 text-sm sm:grid-cols-[minmax(0,1fr)_minmax(0,auto)] sm:gap-x-5"
                >
                  <code className="break-all font-semibold">{row.type}</code>
                  <span className={row.failed ? "font-medium text-destructive" : "text-muted-foreground"}>
                    {outcome(row)}
                  </span>
                  <code className="break-all text-xs text-muted-foreground">{row.source}</code>
                  <time
                    className="text-xs tabular-nums text-muted-foreground sm:text-right"
                    dateTime={row.at}
                    title={row.at}
                  >
                    {dateTime.format(new Date(row.at))}
                  </time>
                </li>
              ))}
            </ol>
          )}
        </section>
      )}
    </MicrofrontendFrame>
  );
}

function Count({ label, value }: { label: string; value: number }) {
  return (
    <div>
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="text-xl font-semibold tabular-nums">{value}</dd>
    </div>
  );
}
