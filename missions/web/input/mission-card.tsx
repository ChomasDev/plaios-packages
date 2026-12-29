import { Button, Facts, cn } from "@plaios/microfrontend";
import type { ReactNode } from "react";
import type { Checkpoint, Control, MissionStatus, MissionView } from "../../src/contracts.js";

const labels: Record<MissionStatus, string> = {
  queued: "In coda",
  waiting: "In attesa",
  running: "In corso",
  retrying: "In attesa di riprovare",
  approval: "Da approvare",
  paused: "In pausa",
  verified: "Verificata",
  failed: "Non riuscita",
  uncertain: "Esito incerto",
  expired: "Scaduta",
  cancelled: "Annullata",
};

const tones: Partial<Record<MissionStatus, string>> = {
  approval: "text-warning",
  uncertain: "text-warning",
  verified: "text-success",
  failed: "text-destructive",
  expired: "text-destructive",
};

const closed: MissionStatus[] = ["failed", "uncertain", "cancelled", "expired"];
const dateFormat = new Intl.DateTimeFormat("it-IT", {
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
});

function Time({ iso }: { iso: string }) {
  return <time dateTime={iso}>{dateFormat.format(new Date(iso))}</time>;
}

function explanation({ status, detail, eventReceivedAt, waitFor }: MissionView) {
  switch (status) {
    case "waiting":
      return waitFor && !eventReceivedAt
        ? "La missione aspetta l’evento indicato nei dettagli."
        : "La missione aspetta che le altre missioni richieste superino le verifiche.";
    case "paused": return "Quando riprendi, la missione prosegue dal primo passo da verificare.";
    case "retrying": return "Il risultato non è ancora confermato. La verifica verrà ripetuta.";
    case "uncertain": return "Controlla se l’operazione è già avvenuta prima di riprovare. Non verrà ripetuta automaticamente.";
    case "expired": return "Il tempo a disposizione è finito prima dell’ultima verifica.";
    case "cancelled": return "Le operazioni già eseguite restano valide. Controlla quelle che erano in corso.";
    case "failed":
      if (detail.startsWith("The operation was declined.")) return "La richiesta è stata rifiutata in Approvazioni.";
      if (detail.startsWith("A prerequisite mission")) return "Una delle missioni richieste non ha superato la verifica.";
      if (detail.startsWith("The operation is no longer available")) return "L’operazione o le sue autorizzazioni sono cambiate.";
      if (detail.includes("Attempt limit reached.")) return "Tentativi esauriti. Controlla l’ultimo risultato prima di riprovare.";
      return "Il passo indicato non ha superato la verifica. Controlla il risultato prima di riprovare.";
  }
}

function stepState(step: Checkpoint, status: MissionStatus, current: boolean) {
  if (step.verifiedAt) return "Verificato";

  if (status === "uncertain" && step.attempts) return "Esito incerto";

  if (closed.includes(status)) return step.attempts ? "Non verificato" : "Non eseguito";

  if (!current) return "In attesa";

  if (status === "approval") return "Da approvare";

  if (status === "running") return "Verifica in corso";

  return status === "retrying" ? "Da riprovare" : "Da verificare";
}

function Step({ step, index, current, status }: {
  step: Checkpoint;
  index: number;
  current: boolean;
  status: MissionStatus;
}) {
  const observed = step.observed ?? (step.verifiedAt ? step.equals : undefined);

  return (
    <li className="flex gap-3" aria-current={current ? "step" : undefined}>
      <span
        aria-hidden="true"
        className={cn(
          "mt-0.5 grid size-5 shrink-0 place-items-center rounded-full border border-input text-xs font-semibold text-muted-foreground",
          current && (status === "approval" ? "border-warning text-warning" : "border-primary text-primary"),
          step.verifiedAt && "border-success bg-success text-background",
        )}
      >
        {step.verifiedAt ? "✓" : index + 1}
      </span>
      <div className="min-w-0">
        <p className="text-[15px] leading-6 font-medium">{step.title}</p>
        <p className="text-sm leading-6 text-muted-foreground">Passo {index + 1} · {stepState(step, status, current)}</p>
        {observed !== undefined && (
          <p className="text-sm leading-6 text-muted-foreground">
            {step.verifiedAt ? "Risultato" : "Ultimo valore"} <strong>{JSON.stringify(observed)}</strong>
            {!step.verifiedAt && <>, atteso <strong>{JSON.stringify(step.equals)}</strong></>}
          </p>
        )}
      </div>
    </li>
  );
}

interface MissionProps {
  mission: MissionView;
  eventsEnabled: boolean;
  listening: boolean;
  busy?: boolean;
  onControl?: (action: Control) => void;
}

/** One mission. Without `onControl` it is over, and its steps fold away. */
export function Mission({ mission, eventsEnabled, listening, busy, onControl }: MissionProps) {
  const { id, goal, status, steps } = mission;
  const verified = steps.filter(({ verifiedAt }) => verifiedAt).length;
  const next = steps[verified];
  const approval = status === "approval";
  const paused = status === "paused";
  const detail = explanation(mission);
  const titleId = "mission-title-" + id;
  const checklist = (
    <ol className="space-y-4" aria-label="Passi della missione">
      {steps.map((step, index) => (
        <Step key={index} step={step} index={index} current={index === verified && Boolean(onControl)} status={status} />
      ))}
    </ol>
  );

  return (
    <article
      id={`mission-${id}`}
      aria-labelledby={titleId}
      className="grid gap-x-14 gap-y-6 py-6 [overflow-wrap:anywhere] lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]"
    >
      <div className="min-w-0 space-y-4">
        <div className="space-y-1">
          <h3 id={titleId} className="text-[17px] leading-6 font-semibold text-pretty">{goal}</h3>
          <p className="text-sm leading-6 text-muted-foreground" aria-live="polite" aria-atomic="true">
            <span className={cn("font-medium", tones[status])}>{labels[status]}</span>
            {" · "}Passi verificati · {verified} di {steps.length}
            {onControl && <>{" · "}Scade il <Time iso={mission.deadline} /></>}
          </p>
        </div>
        {approval && next && (
          <div className="max-w-[65ch] space-y-1 text-[15px] leading-6">
            <p className="font-medium">Il passo {verified + 1} richiede la tua approvazione.</p>
            <p className="text-muted-foreground">
              Apri Approvazioni e valuta la richiesta per <code className="font-mono text-[13px]">{next.capabilityId}</code>.
              {listening && (eventsEnabled
                ? " Se approvi, la missione riprende da questo passo."
                : " Dopo la decisione, torna qui e scegli «Ricontrolla richiesta».")}
            </p>
          </div>
        )}
        {detail && <p className="max-w-[65ch] text-[15px] leading-6">{detail}</p>}
        {mission.nextAttemptAt && status === "retrying" && (
          <p className="text-sm text-muted-foreground">Prossimo tentativo il <Time iso={mission.nextAttemptAt} /></p>
        )}
        {mission.detail.endsWith("Notification delivery could not be confirmed.") && (
          <p className="text-sm text-muted-foreground">Non è stato possibile confermare la consegna della notifica.</p>
        )}
        {onControl && (
          <div className="flex flex-wrap gap-2" role="group" aria-labelledby={titleId}>
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => onControl(paused || approval ? "resume" : "pause")}
            >
              {approval ? "Ricontrolla richiesta" : paused ? "Riprendi" : "Metti in pausa"}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="text-destructive hover:text-destructive"
              disabled={busy}
              onClick={() => {
                if (window.confirm("Vuoi annullare la missione? Le azioni già eseguite resteranno in vigore.")) {
                  onControl("cancel");
                }
              }}
            >
              Annulla missione
            </Button>
          </div>
        )}
      </div>
      <div className="min-w-0 space-y-4">
        {onControl ? checklist : <Fold title="Passi e risultati">{checklist}</Fold>}
        <Fold title="Dettagli tecnici">
          <TechnicalDetails mission={mission} />
        </Fold>
      </div>
    </article>
  );
}

function Fold({ title, children }: { title: string; children: ReactNode }) {
  return (
    <details>
      <summary className="w-fit rounded-md text-sm font-medium text-muted-foreground hover:text-foreground">{title}</summary>
      <div className="mt-3">{children}</div>
    </details>
  );
}

function TechnicalDetails({ mission }: { mission: MissionView }) {
  const { waitFor } = mission;

  return (
    <Facts
      items={[
        { label: "ID missione", value: <code>{mission.id}</code> },
        ...(mission.approvalId ? [{ label: "ID richiesta", value: <code>{mission.approvalId}</code> }] : []),
        { label: "Creata", value: <Time iso={mission.createdAt} /> },
        { label: "Scadenza", value: <Time iso={mission.deadline} /> },
        ...(waitFor ? [
          { label: mission.eventReceivedAt ? "Evento ricevuto" : "Evento richiesto", value: <code>{waitFor.type}</code> },
          { label: "Origine", value: <code>{waitFor.source}</code> },
          { label: "ID di correlazione", value: <code>{waitFor.correlationId}</code> },
        ] : []),
        ...(mission.dependsOn.length ? [{ label: "Missioni richieste", value: mission.dependsOn.join(", ") }] : []),
        ...mission.steps.map((step, index) => ({
          label: `Passo ${index + 1}`,
          value: (
            <>
              <code className="block">{step.capabilityId}{step.action && `:${step.action}`}</code>
              <code className="block">{step.path} = {JSON.stringify(step.equals)}</code>
              <span className="block font-normal text-muted-foreground">
                {step.attempts === 1 ? "1 tentativo" : `${step.attempts} tentativi`}
                {step.verifiedAt && <>, verificato il <Time iso={step.verifiedAt} /></>}
              </span>
            </>
          ),
        })),
      ]}
    />
  );
}
