"use client";

import { useState } from "react";
import {
  Button,
  CardTitle,
  Empty,
  MicrofrontendFrame,
  Notice,
  cn,
  type MicrofrontendProps,
} from "@plaios/microfrontend";
import type { ReviewedSkill, SkillRevision, SkillsData } from "../../src/contracts.js";
import { instruction } from "./instruction.js";

type Actions = NonNullable<SkillsData["actions"]>;
type Operation = (actions: Actions) => Promise<SkillsData>;

const date = new Intl.DateTimeFormat("it-IT", { dateStyle: "medium" });
const number = new Intl.NumberFormat("it-IT", { maximumFractionDigits: 1 });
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
  const active = skills.filter((skill) => skill.pending === null && skill.active !== null);
  const inactive = skills.filter((skill) => skill.pending === null && skill.active === null);
  const disabled = busy || !data?.actions || !snapshot?.configured;

  return (
    <MicrofrontendFrame
      component={component}
      title="Procedure apprese"
      description="Quello che l’agente ha imparato dalle attività ripetute e dalle tue correzioni. Usa solo le versioni che approvi."
      actions={skills.length > 0 && (
        <Button variant="ghost" disabled={disabled} onClick={() => run((api) => api.refresh())}>
          {busy ? "Attendi…" : "Aggiorna"}
        </Button>
      )}
    >
      {error && <Notice tone="error">{error}</Notice>}
      {!snapshot?.configured ? (
        <Notice role="status">
          {snapshot?.configured === false
            ? "Imposta AGENT_OS_USER_ID sul server per esaminare le tue procedure."
            : "Caricamento delle procedure…"}
        </Notice>
      ) : !skills.length ? (
        <Empty title="Ancora nessuna procedura">
          Quando una sequenza di passaggi riesce due volte, o correggi un’attività, la trovi qui da approvare o scartare.
        </Empty>
      ) : (
        <div className="max-w-4xl space-y-12 [overflow-wrap:anywhere]" aria-busy={busy}>
          <Group title="Da valutare" skills={pending} disabled={disabled} run={run} />
          <Group title="Attive" skills={active} disabled={disabled} run={run} />
          <Group title="Non attive" skills={inactive} disabled={disabled} run={run} />
        </div>
      )}
    </MicrofrontendFrame>
  );
}

interface GroupProps {
  title: string;
  skills: ReviewedSkill[];
  disabled: boolean;
  run(operation: Operation): Promise<void>;
}

function Group({ title, skills, disabled, run }: GroupProps) {
  if (!skills.length) return null;

  return (
    <section>
      <CardTitle>{title}</CardTitle>
      <div className="divide-y">
        {skills.map((skill) => <Skill key={skill.id} skill={skill} disabled={disabled} run={run} />)}
      </div>
    </section>
  );
}

function Skill({ skill, disabled, run }: Omit<GroupProps, "title" | "skills"> & { skill: ReviewedSkill }) {
  const isCurrent = ({ version }: SkillRevision) => version === skill.pending || version === skill.active;
  const revisions = [...skill.revisions].reverse();
  const current = revisions.filter(isCurrent);
  const previous = revisions.filter((revision) => !isCurrent(revision));
  // A paused skill has nothing current, so its latest version stays in view.
  const shown = current.length ? current : previous.splice(0, 1);
  const show = (revision: SkillRevision) => (
    <Revision key={revision.version} skill={skill} revision={revision} disabled={disabled} run={run} />
  );

  return (
    <article className="space-y-5 py-6">
      <div>
        <h3 className="font-mono text-sm leading-6 font-medium">{skill.steps.join(" → ")}</h3>
        <p className="text-sm leading-6 text-muted-foreground">
          Riuscita {number.format(skill.successful)} volte su {number.format(skill.observed)}
          {skill.successRate !== null && " (" + percentage.format(skill.successRate) + ")"}
          {skill.meanDurationMs !== null && ", in media in " + number.format(skill.meanDurationMs / 1_000) + " s"}
          {skill.lastFailure && ". Ultimo errore: " + failures[skill.lastFailure]}
        </p>
      </div>
      {shown.map(show)}
      {previous.length > 0 && (
        <details>
          <summary className="w-fit rounded-md text-sm font-medium text-muted-foreground hover:text-foreground">Versioni precedenti</summary>
          <div className="space-y-6 pt-4">{previous.map(show)}</div>
        </details>
      )}
    </article>
  );
}

function Revision({ skill, revision, disabled, run }: Omit<GroupProps, "title" | "skills"> & {
  skill: ReviewedSkill;
  revision: SkillRevision;
}) {
  const { id, active, pending } = skill;
  const { version, approvedAt, dismissedAt, helpful, unhelpful, attempts, successes } = revision;
  const current = active === version;
  const proposal = pending === version;
  const canRollback = approvedAt && active !== null && version < active;
  const state = revision.supersededAt ? "superata"
    : dismissedAt ? "scartata" : current ? "attiva" : proposal ? "da valutare" : "approvata";

  return (
    <section className="space-y-3" aria-label={"Versione " + version}>
      <p className="text-sm leading-6 text-muted-foreground">
        <span className={cn("font-medium text-foreground", current && "text-success", proposal && "text-warning")}>
          Versione {version}, {state}
        </span>
        {" · "}{revision.reason === "correction" ? "da una tua correzione" : "da una procedura ripetuta"}
        {" · "}<time dateTime={revision.createdAt}>{date.format(new Date(revision.createdAt))}</time>
      </p>
      <ol className="ml-5 max-w-[65ch] list-decimal space-y-1 text-[15px] leading-6 marker:text-muted-foreground marker:[font-variant-numeric:normal]">
        {revision.instructions.map((step) => <li key={step}>{instruction(step, skill.steps)}</li>)}
      </ol>
      {approvedAt && (
        <p className="text-sm leading-6 text-muted-foreground">
          {attempts
            ? "Da quando è attiva è riuscita " + number.format(successes) + " volte su " + number.format(attempts)
            : "Non ancora usata"}
          {(helpful > 0 || unhelpful > 0) && `. Per te utile ${number.format(helpful)} volte, non utile ${number.format(unhelpful)}`}.
        </p>
      )}
      <div className="flex flex-wrap gap-2 empty:hidden">
        {proposal && (
          <>
            <Button size="sm" disabled={disabled} onClick={() => run((api) => api.approve(id, version))}>
              Approva e attiva
            </Button>
            <Button size="sm" variant="ghost" disabled={disabled} onClick={() => run((api) => api.dismiss(id, version))}>
              Scarta
            </Button>
          </>
        )}
        {current && (
          <>
            <Button size="sm" variant="outline" disabled={disabled} onClick={() => run((api) => api.feedback(id, version, true))}>
              Utile
            </Button>
            <Button size="sm" variant="outline" disabled={disabled} onClick={() => run((api) => api.feedback(id, version, false))}>
              Non utile
            </Button>
            <Button size="sm" variant="ghost" disabled={disabled} onClick={() => run((api) => api.pause(id, version))}>
              Metti in pausa
            </Button>
          </>
        )}
        {approvedAt && active === null && (
          <Button size="sm" variant="outline" disabled={disabled} onClick={() => run((api) => api.approve(id, version))}>
            Riattiva la versione {version}
          </Button>
        )}
        {canRollback && (
          <Button size="sm" variant="outline" disabled={disabled} onClick={() => run((api) => api.rollback(id, version, active))}>
            Torna alla versione {version}
          </Button>
        )}
      </div>
    </section>
  );
}
