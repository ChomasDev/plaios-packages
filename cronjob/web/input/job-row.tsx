import { Button, Facts, Notice, Switch, cn } from "@plaios/microfrontend";
import { useId, useState, type ReactNode } from "react";

import { describeSchedule } from "./schedule.js";
import type { CronActions, CronData, Cronjob } from "./types.js";

const dateTime = new Intl.DateTimeFormat("it-IT", { dateStyle: "medium", timeStyle: "short" });

interface JobRowProps {
  job: Cronjob;
  open: boolean;
  actions?: CronActions;
  onToggle(): void;
  onChange?(data: CronData): void;
  /** Buttons before "Elimina" in the open row. */
  children?: ReactNode;
}

/** One automation: its name, when it runs and its switch. Opening it shows the request and the rest. */
export function JobRow({ job, open, actions, onToggle, onChange, children }: JobRowProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const detailId = useId();
  const active = job.status === "active";
  const words = describeSchedule(job.cronExpression);

  async function run(operation: () => Promise<CronData>) {
    setBusy(true);
    setError(undefined);

    try {
      const next = await operation();
      onChange?.(next);
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setBusy(false);
    }
  }

  function remove() {
    if (!actions) return;

    if (!window.confirm(`Eliminare “${job.name}”? Non partirà più e non potrai recuperarla.`)) return;

    void run(() => actions.remove(job.id));
  }

  return (
    <li id={`cron-job-${job.id}`} className="py-4">
      <div className="flex items-center gap-4">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={detailId}
          onClick={onToggle}
          className="min-w-0 flex-1 rounded-md text-left outline-none focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring"
        >
          <span className="flex gap-1 text-[15px] leading-6 font-semibold">
            <span className="min-w-0 [overflow-wrap:anywhere]">{job.name}</span>
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
              className={cn("mt-1 size-4 shrink-0 text-muted-foreground transition-transform", open && "rotate-180")}
            >
              <path d="m6 9 6 6 6-6" />
            </svg>
          </span>
          <span className="block text-sm leading-6 text-muted-foreground">
            {active ? null : "In pausa. "}
            {words ?? <code className="font-mono text-[13px]">{job.cronExpression}</code>}
          </span>
        </button>
        <Switch
          aria-label={`${job.name} attiva`}
          checked={active}
          disabled={busy || !actions}
          onChange={() => actions && void run(() => active ? actions.suspend(job.id) : actions.resume(job.id))}
        />
      </div>
      {job.lastError ? <Notice tone="error" className="mt-2 text-sm">L’ultima esecuzione non è riuscita. {job.lastError}</Notice> : null}
      {error ? <Notice tone="error" className="mt-2 text-sm">Non ha funzionato. {error}</Notice> : null}
      {open ? (
        <div id={detailId} className="mt-4 max-w-2xl space-y-5">
          <p className="text-[15px] leading-6 whitespace-pre-wrap [overflow-wrap:anywhere]">{job.prompt}</p>
          <Facts
            items={[
              { label: "Ultima esecuzione", value: formatDate(job.lastRunAt) },
              { label: "Risposta su", value: job.preferredOutputChannel ?? "Canale automatico" },
              { label: "Fuso orario", value: job.timezone },
              { label: "Espressione cron", value: <code className="font-mono text-[13px]">{job.cronExpression}</code> },
              { label: "Ultima modifica", value: formatDate(job.updatedAt) },
            ]}
          />
          <div className="flex flex-wrap gap-2">
            {children}
            {actions ? (
              <Button variant="ghost" size="sm" className="text-destructive hover:text-destructive" disabled={busy} onClick={remove}>
                Elimina
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}
    </li>
  );
}

export function errorMessage(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason);
}

function formatDate(value?: string): string {
  if (!value) return "Mai";

  const date = new Date(value);

  return Number.isNaN(date.getTime()) ? value : dateTime.format(date);
}
