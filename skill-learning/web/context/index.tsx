"use client";

import { useState } from "react";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  MicrofrontendFrame,
  type MicrofrontendProps,
} from "@plaios/microfrontend";
import type { ReviewedSkill, SkillRevision, SkillsData } from "../../src/contracts.js";
import { instruction } from "./instruction.js";

type Actions = NonNullable<SkillsData["actions"]>;
type Operation = (actions: Actions) => Promise<SkillsData>;

const date = new Intl.DateTimeFormat("it-IT", { dateStyle: "medium", timeStyle: "short" });
const number = new Intl.NumberFormat("it-IT");
const percentage = new Intl.NumberFormat("it-IT", { style: "percent" });
const failures = {
  timeout: "tempo scaduto",
  cancelled: "operazione annullata",
  denied: "autorizzazione negata",
  other: "causa sconosciuta",
};

export default function SkillsPage({ component, data }: MicrofrontendProps<SkillsData>) {
  const [result, setResult] = useState<{ from: SkillsData; value: SkillsData }>();
  const snapshot = result && result.from === data ? result.value : data;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function run(operation: Operation) {
    if (!data?.actions || !snapshot?.configured || busy) return;

    setBusy(true);
    setError("");

    try {
      setResult({ from: data, value: await operation(data.actions) });
    } catch {
      setError("Modifica non confermata. Aggiorna l’elenco e verifica la versione della procedura.");
    } finally {
      setBusy(false);
    }
  }

  const skills = snapshot?.configured ? snapshot.skills : [];
  const pending = skills.filter((skill) => skill.pending !== null);
  const active = skills.filter((skill) => skill.active !== null);
  const sorted = [...pending, ...skills.filter((skill) => skill.pending === null)];
  const disabled = busy || !data?.actions || !snapshot?.configured;

  return (
    <MicrofrontendFrame
      component={component}
      title="Procedure apprese"
      description="Valuta le procedure apprese dalle attività ricorrenti e dalle tue correzioni. Solo le versioni approvate guidano le risposte. L’uso degli strumenti richiede sempre le autorizzazioni previste."
    >
      <div className="skill-library" aria-busy={busy}>
        {snapshot?.configured && (
          <div className="skill-toolbar">
            <h2 className="text-lg font-medium" aria-live="polite">
              Da valutare {number.format(pending.length)} · Attive {number.format(active.length)}
            </h2>
            <Button variant="outline" disabled={disabled} onClick={() => run((api) => api.refresh())}>
              {busy ? "Aggiornamento…" : "Aggiorna"}
            </Button>
          </div>
        )}
        {skills.length > 0 && !pending.length && (
          <p role="status" className="text-sm text-muted-foreground">Nessuna nuova versione da valutare.</p>
        )}
        {error && <p role="alert" className="text-destructive">{error}</p>}
        {!snapshot?.configured ? (
          <p role="status">
            {snapshot?.configured === false
              ? "Imposta AGENT_OS_USER_ID sul server per esaminare le tue procedure."
              : "Caricamento delle procedure…"}
          </p>
        ) : !skills.length ? (
          <Card>
            <CardHeader>
              <CardTitle>Nessuna proposta da valutare</CardTitle>
              <CardDescription>
                Quando la stessa procedura riesce due volte o correggi un’attività in più passaggi,
                qui troverai una proposta da approvare o scartare.
              </CardDescription>
            </CardHeader>
          </Card>
        ) : sorted.map((skill) => (
          <Card key={skill.id}>
            <CardHeader>
              <div className="skill-toolbar">
                <CardTitle className="break-all">{skill.steps.join(" → ")}</CardTitle>
                <div className="skill-actions">
                  {skill.pending && <Badge>Da valutare · v{skill.pending}</Badge>}
                  {skill.active && <Badge variant="success">Attiva · v{skill.active}</Badge>}
                  {!skill.pending && !skill.active && <Badge variant="outline">Inattiva</Badge>}
                </div>
              </div>
              <CardDescription>
                Esecuzioni riuscite {number.format(skill.successful)} su {number.format(skill.observed)}
                {skill.successRate !== null && " (" + percentage.format(skill.successRate) + ")"}
                {skill.meanDurationMs !== null && " · Tempo medio degli strumenti " + number.format(skill.meanDurationMs) + " ms"}
                {skill.lastFailure && " · Ultimo errore – " + failures[skill.lastFailure]}
              </CardDescription>
            </CardHeader>
            <CardContent>
              {[...skill.revisions].reverse().map((revision) => (
                <Revision
                  key={revision.version}
                  skill={skill}
                  revision={revision}
                  disabled={disabled}
                  run={run}
                />
              ))}
            </CardContent>
          </Card>
        ))}
      </div>
    </MicrofrontendFrame>
  );
}

function Revision({ skill, revision, disabled, run }: {
  skill: ReviewedSkill;
  revision: SkillRevision;
  disabled: boolean;
  run(operation: Operation): Promise<void>;
}) {
  const { id, active, pending } = skill;
  const { version, approvedAt, dismissedAt, helpful, unhelpful, attempts, successes } = revision;
  const current = active === version;
  const proposal = pending === version;
  const canRollback = approvedAt && active !== null && version < active;
  const state = revision.supersededAt ? "Superata"
    : dismissedAt ? "Scartata" : current ? "Attiva" : proposal ? "Proposta" : "Approvata";

  return (
    <section className="skill-revision" aria-label={"Versione " + version}>
      <h3 className="font-medium">
        v{version} · {state} · {revision.reason === "correction" ? "Correzione dell’utente" : "Procedura ripetuta"}
      </h3>
      <ol className="ml-5 list-decimal space-y-1">
        {revision.instructions.map((step) => <li key={step}>{instruction(step, skill.steps)}</li>)}
      </ol>
      <p className="text-xs text-muted-foreground">
        <time dateTime={revision.createdAt}>{date.format(new Date(revision.createdAt))}</time>
        {approvedAt && (attempts
          ? " · Dopo il suggerimento, esecuzioni riuscite " + number.format(successes) + " su " + number.format(attempts)
          : " · Nessuna esecuzione dopo il suggerimento")}
        {approvedAt && " · Voti positivi " + number.format(helpful) + " · Voti negativi " + number.format(unhelpful)}
      </p>
      <div className="skill-actions">
        {proposal && (
          <>
            <Button disabled={disabled} onClick={() => run((api) => api.approve(id, version))}>
              Approva e attiva v{version}
            </Button>
            <Button variant="outline" disabled={disabled} onClick={() => run((api) => api.dismiss(id, version))}>
              Scarta
            </Button>
          </>
        )}
        {current && (
          <>
            <Button variant="outline" disabled={disabled} onClick={() => run((api) => api.pause(id, version))}>
              Metti in pausa
            </Button>
            <Button variant="secondary" disabled={disabled} onClick={() => run((api) => api.feedback(id, version, true))}>
              Utile
            </Button>
            <Button variant="secondary" disabled={disabled} onClick={() => run((api) => api.feedback(id, version, false))}>
              Non utile
            </Button>
          </>
        )}
        {approvedAt && active === null && (
          <Button variant="outline" disabled={disabled} onClick={() => run((api) => api.approve(id, version))}>
            Riattiva v{version}
          </Button>
        )}
        {canRollback && (
          <Button variant="outline" disabled={disabled} onClick={() => run((api) => api.rollback(id, version, active))}>
            Ripristina v{version}
          </Button>
        )}
      </div>
    </section>
  );
}
