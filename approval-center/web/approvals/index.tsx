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
/** How often the time left on a request is brought up to date. */
const REFRESH_MS = 30_000;
const statuses = {
  granted: "Approvata",
  denied: "Rifiutata",
  used: "Partita",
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
        ? "Salvato solo in parte. Controlla la cronologia e i permessi permanenti."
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
      description="Prima di cambiare qualcosa PLAIOS ti mostra che cosa vuole fare. Quando approvi parte subito, e la risposta arriva nella chat di prima."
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
                    <li key={item.id} className="space-y-4 py-6">
                      <Request item={item} whole>
                        Scade {timeLeft(item.expiresAt - now)} (<Timestamp at={item.expiresAt} />)
                      </Request>
                      <div className="flex flex-wrap items-center gap-2" role="group" aria-label={`Decidi: ${titleOf(item)}`}>
                        <Button
                          disabled={busy || !actions}
                          onClick={() => actions && perform(
                            () => actions.grant(item.id),
                            "Approvata: PLAIOS parte adesso.",
                          )}
                        >
                          Solo questa volta
                        </Button>
                        {item.scopeLabel && (
                          <Button
                            variant="outline"
                            disabled={busy || !actions}
                            onClick={() => actions && perform(
                              () => actions.always(item.id),
                              "Approvata: PLAIOS parte adesso, e d’ora in poi non chiede più.",
                            )}
                          >
                            Sempre
                          </Button>
                        )}
                        <Button
                          variant="ghost"
                          disabled={busy || !actions}
                          onClick={() => actions && perform(
                            () => actions.deny(item.id),
                            "Rifiutata. La stessa richiesta resta bloccata fino alla scadenza.",
                          )}
                        >
                          Rifiuta
                        </Button>
                      </div>
                      {item.scopeLabel && (
                        <p className="max-w-[65ch] text-sm leading-6 text-muted-foreground">
                          {item.scopeLabel === item.preview
                            ? "«Sempre» vale solo per questo comando, scritto così."
                            : <>«Sempre» vale per <Code>{item.scopeLabel}</Code>, finché il file non cambia.</>}
                        </p>
                      )}
                    </li>
                  ))}
                </ol>
                {pending.some((item) => !item.preview) && (
                  <p className="max-w-[65ch] text-sm leading-6 text-muted-foreground">
                    Dove i parametri sono nascosti, confronta ID e impronta con quelli in chat o nella missione.
                    Rifiuta le richieste che non riconosci.
                  </p>
                )}
              </>
            )}
          </section>
          {snapshot.permissions.length > 0 && (
            <section aria-labelledby="approval-permissions">
              <CardTitle id="approval-permissions">Permessi permanenti</CardTitle>
              <ul className="divide-y">
                {snapshot.permissions.map((permission) => (
                  <li key={permission.id} className="flex items-start justify-between gap-x-6 gap-y-2 py-4 max-sm:flex-col">
                    <div className="min-w-0 flex-1 text-sm leading-6 text-muted-foreground">
                      <Code>{permission.label}</Code>
                      <p>
                        {permission.lastUsedAt
                          ? <>Usato l’ultima volta il <Timestamp at={permission.lastUsedAt} /></>
                          : <>Dato il <Timestamp at={permission.createdAt} /></>}
                      </p>
                    </div>
                    <Button
                      variant="ghost"
                      disabled={busy || !actions}
                      aria-label={`Revoca il permesso: ${permission.label}`}
                      onClick={() => actions && perform(
                        () => actions.revoke(permission.id),
                        "Permesso revocato. La prossima volta PLAIOS chiede di nuovo.",
                      )}
                    >
                      Revoca
                    </Button>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {history.length > 0 && (
            <section aria-labelledby="approval-history">
              <CardTitle id="approval-history">Cronologia</CardTitle>
              <ol className="divide-y">
                {history.map((item) => {
                  const status = item.status === "granted" && item.expiresAt <= now
                    ? "expired" : item.status;

                  return (
                    <li key={item.id} className="flex items-start justify-between gap-x-6 py-4 max-sm:flex-col">
                      <Request item={item}>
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
                  “Partita” indica che l’azione è iniziata. Com’è andata lo leggi nella chat.
                </p>
              )}
            </section>
          )}
        </div>
      )}
    </MicrofrontendFrame>
  );
}

/** The exact action when it is known. Otherwise its kind, with what is needed to recognize it. */
function Request({ item, whole, children }: {
  item: ApprovalSnapshot["pending"][number];
  whole?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="min-w-0 flex-1 basis-72 text-sm leading-6 text-muted-foreground">
      <h3 className="text-[15px] font-semibold text-foreground">{titleOf(item)}</h3>
      {item.preview && (
        <Code className={cn("my-1 block", whole ? "max-h-96 overflow-y-auto" : "line-clamp-3")}>{item.preview}</Code>
      )}
      <p>{children}</p>
      {!item.preview && (
        <p>
          <code className="font-mono text-[13px]">{item.capabilityId}</code>
          {" · "}ID <code className="font-mono text-[13px] select-all">{item.id}</code>
          {" · "}Impronta <code className="font-mono text-[13px] font-semibold text-foreground select-all">{item.fingerprintPrefix}</code>
        </p>
      )}
    </div>
  );
}

function titleOf({ preview: exact, description }: ApprovalSnapshot["pending"][number]) {
  const title = preview(description);

  return exact ? title.split(" · ", 1)[0]! : title;
}

function Code({ className, children }: { className?: string; children: ReactNode }) {
  return <code className={cn("font-mono text-[13px] leading-6 whitespace-pre-wrap text-foreground", className)}>{children}</code>;
}

function Timestamp({ at }: { at: number }) {
  return <time dateTime={new Date(at).toISOString()}>{dateTime.format(at)}</time>;
}

function timeLeft(ms: number) {
  const minutes = Math.ceil(ms / 60_000);
  const relative = new Intl.RelativeTimeFormat("it-IT");

  return minutes < 60 ? relative.format(minutes, "minute") : relative.format(Math.round(minutes / 60), "hour");
}
