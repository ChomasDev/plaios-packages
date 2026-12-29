"use client";

import {
  Button,
  CardTitle,
  Empty,
  MicrofrontendFrame,
  Notice,
  cn,
  type MicrofrontendProps,
} from "@plaios/microfrontend";
import { useEffect, useState, type ReactNode } from "react";
import type { ApprovalDashboard, ApprovalSnapshot } from "../../src/index.js";
import { preview } from "./preview.js";

const dateTime = new Intl.DateTimeFormat("it-IT", {
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
});
const nextStep = "In chat ripeti il comando con gli stessi parametri prima della scadenza. Una missione può riprendere da sola.";
/** How often the time left on a request is brought up to date. */
const REFRESH_MS = 30_000;
const statuses = {
  granted: "Approvata una volta",
  denied: "Rifiutata",
  used: "Utilizzata",
  expired: "Scaduta",
};

export default function ApprovalPage({ component, data }: MicrofrontendProps<ApprovalDashboard>) {
  const [update, setUpdate] = useState<{ from: ApprovalDashboard; snapshot: ApprovalSnapshot }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [now, setNow] = useState(Date.now);
  const snapshot = update && update.from === data ? update.snapshot : data;
  const actions = data?.actions;
  const pending = snapshot?.pending.filter((row) => row.expiresAt > now) ?? [];
  const history: ApprovalSnapshot["history"] = [
    ...(snapshot?.pending ?? [])
      .filter((row) => row.expiresAt <= now)
      .reverse()
      .map((row) => ({ ...row, status: "expired" as const, decidedAt: row.expiresAt })),
    ...(snapshot?.history ?? []),
  ];

  useEffect(() => {
    if (!snapshot) return;

    const active = [...snapshot.pending, ...snapshot.history.filter((row) => row.status === "granted")];
    const next = active.reduce((first, { expiresAt }) =>
      expiresAt > now ? Math.min(first, expiresAt) : first, Infinity);

    if (!Number.isFinite(next)) return;

    const timer = setTimeout(() => setNow(Date.now()), Math.min(REFRESH_MS, Math.max(0, next - Date.now()) + 1));

    return () => clearTimeout(timer);
  }, [snapshot, now]);

  async function perform(operation: () => Promise<ApprovalSnapshot>, confirmation: string) {
    if (!data || busy) return;

    setBusy(true);
    setError("");
    setNotice("");

    try {
      const result = await operation();
      setUpdate({ from: data, snapshot: result });
      setNotice(result.warning
        ? "Decisione salvata. Avviso non consegnato. Controlla la cronologia."
        : confirmation);
    } catch {
      setError("Esito non confermato. Aggiorna l’elenco e controlla la cronologia.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <MicrofrontendFrame
      component={component}
      title="Approvazioni"
      description={"Ogni approvazione vale una volta. " + nextStep}
      actions={snapshot?.configured && (
        <Button
          variant="ghost"
          disabled={busy || !actions}
          onClick={() => actions && perform(actions.refresh, "Elenco aggiornato.")}
        >
          {busy ? "Attendi…" : "Aggiorna"}
        </Button>
      )}
    >
      {!snapshot ? (
        <Notice role="status">Caricamento delle richieste…</Notice>
      ) : !snapshot.configured ? (
        <Notice tone="error">
          Imposta AGENT_OS_USER_ID sul server per esaminare le richieste. Le azioni protette restano bloccate.
        </Notice>
      ) : (
        <div className="max-w-5xl space-y-12 [overflow-wrap:anywhere]" aria-busy={busy}>
          <section aria-labelledby="approval-queue">
            <CardTitle id="approval-queue">Richieste in attesa</CardTitle>
            {error && <Notice tone="error" className="mt-3">{error}</Notice>}
            {notice && <Notice className="mt-3" role="status">{notice}</Notice>}
            {!pending.length ? (
              <Empty title="Nessuna richiesta da approvare" className="pt-3">
                Le azioni protette compariranno qui prima di partire.
              </Empty>
            ) : (
              <>
                <ol className="divide-y">
                  {pending.map((item) => (
                    <li key={item.id} className="flex flex-wrap items-start justify-between gap-x-10 gap-y-4 py-6">
                      <Request item={item} title={preview(item.description)}>
                        Scade {timeLeft(item.expiresAt - now)} (<Timestamp at={item.expiresAt} />)
                      </Request>
                      <div
                        className="flex flex-wrap gap-2"
                        role="group"
                        aria-label={`Valuta la richiesta ${item.id}, impronta ${item.fingerprintPrefix}`}
                      >
                        <Button
                          disabled={busy || !actions}
                          onClick={() => actions && perform(
                            () => actions.grant(item.id),
                            "Richiesta approvata. " + nextStep,
                          )}
                        >
                          Approva una volta
                        </Button>
                        <Button
                          variant="outline"
                          disabled={busy || !actions}
                          onClick={() => actions && perform(
                            () => actions.deny(item.id),
                            "Richiesta rifiutata. I tentativi identici restano bloccati fino alla scadenza.",
                          )}
                        >
                          Rifiuta
                        </Button>
                      </div>
                    </li>
                  ))}
                </ol>
                <p className="max-w-[65ch] text-sm leading-6 text-muted-foreground">
                  Confronta ID e impronta con quelli in chat o nella missione: se cambiano i parametri, cambia
                  l’impronta. Rifiuta le richieste che non riconosci.
                </p>
              </>
            )}
          </section>
          {history.length > 0 && (
            <section aria-labelledby="approval-history">
              <CardTitle id="approval-history">Cronologia</CardTitle>
              <ol className="divide-y">
                {history.map((item) => {
                  const status = item.status === "granted" && item.expiresAt <= now
                    ? "expired" : item.status;

                  return (
                    <li key={item.id} className="flex items-start justify-between gap-x-6 py-4 max-sm:flex-col">
                      <Request item={item} title={preview(item.description)}>
                        {status === "granted" && "Scade il "}
                        <Timestamp at={
                          status === "granted" || status === "expired"
                            ? item.expiresAt : item.usedAt ?? item.decidedAt
                        } />
                      </Request>
                      <span className={cn("shrink-0 text-sm leading-6 text-muted-foreground", status === "granted" && "text-success")}>
                        {statuses[status]}
                      </span>
                    </li>
                  );
                })}
              </ol>
              {history.some((item) => item.status === "used") && (
                <p className="text-sm leading-6 text-muted-foreground">
                  “Utilizzata” indica che l’approvazione è già servita per un tentativo. Questo non conferma che l’azione sia riuscita.
                </p>
              )}
            </section>
          )}
        </div>
      )}
    </MicrofrontendFrame>
  );
}

function Request({ item, title, children }: {
  item: ApprovalSnapshot["pending"][number];
  title: string;
  children: ReactNode;
}) {
  return (
    <div className="min-w-0 flex-1 basis-72 text-sm leading-6 text-muted-foreground">
      <h3 className="text-[15px] font-semibold text-foreground">{title}</h3>
      <p>
        <code className="font-mono text-[13px]">{item.capabilityId}</code>
        {" · "}{children}
      </p>
      <p>
        ID <code className="font-mono text-[13px] select-all">{item.id}</code>
        {" · "}Impronta <code className="font-mono text-[13px] font-semibold text-foreground select-all">{item.fingerprintPrefix}</code>
      </p>
    </div>
  );
}

function Timestamp({ at }: { at: number }) {
  return <time dateTime={new Date(at).toISOString()}>{dateTime.format(at)}</time>;
}

function timeLeft(ms: number) {
  const minutes = Math.ceil(ms / 60_000);
  const relative = new Intl.RelativeTimeFormat("it-IT");

  return minutes < 60 ? relative.format(minutes, "minute") : relative.format(Math.round(minutes / 60), "hour");
}
