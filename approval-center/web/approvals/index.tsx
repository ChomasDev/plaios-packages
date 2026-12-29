"use client";

import { Badge, Button, MicrofrontendFrame, type MicrofrontendProps } from "@plaios/microfrontend";
import { useEffect, useState } from "react";
import type { ApprovalDashboard, ApprovalSnapshot } from "../../src/index.js";
import { preview } from "./preview.js";

const dateTime = new Intl.DateTimeFormat("it-IT", { dateStyle: "medium", timeStyle: "medium" });
const nextStep = "In chat, dopo l’approvazione ripeti il comando con gli stessi parametri prima della scadenza. Una missione può riprendere da sola.";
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

    const timer = setTimeout(() => setNow(Date.now()), Math.max(0, next - Date.now()) + 1);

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
    >
      {!snapshot ? (
        <p role="status">Caricamento delle richieste…</p>
      ) : !snapshot.configured ? (
        <p role="alert">Imposta AGENT_OS_USER_ID sul server per esaminare le richieste. Le azioni protette restano bloccate.</p>
      ) : (
        <div className="approval-center max-w-5xl space-y-9" aria-busy={busy}>
          <section aria-labelledby="approval-queue">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b pb-3">
              <h2 id="approval-queue" className="flex items-center gap-2 text-lg font-semibold">
                Richieste in attesa
                <Badge variant="secondary">{pending.length}</Badge>
              </h2>
              <Button
                variant="outline"
                disabled={busy || !actions}
                onClick={() => actions && perform(actions.refresh, "Elenco aggiornato.")}
              >
                Aggiorna
              </Button>
            </div>
            {error && <p className="mt-4 text-sm text-destructive" role="alert">{error}</p>}
            {notice && <p className="mt-4 text-sm" role="status">{notice}</p>}
            {!pending.length ? (
              <p className="py-6 text-sm text-muted-foreground">Nessuna richiesta da approvare.</p>
            ) : (
              <>
                <p className="mt-4 text-sm text-muted-foreground">
                  Confronta l’ID con quello nella chat o nella missione. Se cambiano i parametri, cambia anche
                  l’impronta. Rifiuta le richieste che non riconosci.
                </p>
                <ol className="divide-y">
                  {pending.map((item) => (
                    <li key={item.id} className="flex flex-wrap items-center justify-between gap-4 py-5">
                      <Request item={item}>
                        Scade il <Timestamp at={item.expiresAt} />
                      </Request>
                      <div
                        className="flex flex-wrap gap-2"
                        role="group"
                        aria-label={`Valuta la richiesta ${item.id}, impronta ${item.fingerprintPrefix}`}
                      >
                        <Button
                          variant="destructive"
                          disabled={busy || !actions}
                          onClick={() => actions && perform(
                            () => actions.deny(item.id),
                            "Richiesta rifiutata. I tentativi identici restano bloccati fino alla scadenza.",
                          )}
                        >
                          Rifiuta
                        </Button>
                        <Button
                          disabled={busy || !actions}
                          onClick={() => actions && perform(
                            () => actions.grant(item.id),
                            "Richiesta approvata. " + nextStep,
                          )}
                        >
                          Approva una volta
                        </Button>
                      </div>
                    </li>
                  ))}
                </ol>
              </>
            )}
          </section>
          <section aria-labelledby="approval-history">
            <h2 id="approval-history" className="border-b pb-3 text-lg font-semibold">Cronologia</h2>
            {history.some((item) => item.status === "used") && (
              <p className="mt-4 text-sm text-muted-foreground">
                “Utilizzata” indica che l’approvazione è già servita per un tentativo. Questo non conferma che l’azione sia riuscita.
              </p>
            )}
            {!history.length ? (
              <p className="py-6 text-sm text-muted-foreground">Qui vedrai le richieste già esaminate o scadute.</p>
            ) : (
              <ol className="divide-y">
                {history.map((item) => {
                  const status = item.status === "granted" && item.expiresAt <= now
                    ? "expired" : item.status;

                  return (
                    <li key={item.id} className="flex flex-wrap items-start justify-between gap-3 py-4">
                      <Request item={item}>
                        {status === "granted" && "Scade il "}
                        <Timestamp at={
                          status === "granted" || status === "expired"
                            ? item.expiresAt : item.usedAt ?? item.decidedAt
                        } />
                      </Request>
                      <Badge variant={status === "granted" ? "success" : "outline"}>
                        {statuses[status]}
                      </Badge>
                    </li>
                  );
                })}
              </ol>
            )}
          </section>
        </div>
      )}
    </MicrofrontendFrame>
  );
}

function Request({ item, children }: {
  item: ApprovalSnapshot["pending"][number];
  children: React.ReactNode;
}) {
  return (
    <div className="min-w-0 space-y-1 text-sm">
      <h3 className="break-all font-semibold">{item.capabilityId}</h3>
      <p>{preview(item.description)}</p>
      <p className="text-xs text-muted-foreground">
        ID richiesta <code className="select-all break-all">{item.id}</code>
      </p>
      <p className="text-xs">
        Impronta <code className="select-all font-semibold">{item.fingerprintPrefix}</code>
      </p>
      <p className="text-xs tabular-nums text-muted-foreground">{children}</p>
    </div>
  );
}

function Timestamp({ at }: { at: number }) {
  return <time dateTime={new Date(at).toISOString()}>{dateTime.format(at)}</time>;
}
