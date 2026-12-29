"use client";

import {
  Button,
  ConfigurationEditor,
  Empty,
  InstanceSummary,
  MicrofrontendFrame,
  Notice,
  type MicrofrontendProps,
} from "@plaios/microfrontend";
import { memo, useEffect, useState } from "react";

import { JobForm } from "./job-form.js";
import { JobRow, errorMessage } from "./job-row.js";
import { CRONJOB_OPENUI } from "./openui.js";
import type { CronData, Cronjob } from "./types.js";

/** What the form is open for: a blank automation, a change to one or a copy of it. */
type Draft = { source?: Cronjob; isCopy?: boolean };

export default function CronjobInputSurface({ component, data, onSaveConfig }: MicrofrontendProps<CronData>) {
  // Deep links: ?job=<id> opens that automation, ?edit=<id> its form.
  const query = new URLSearchParams(location.hash.split("?")[1] ?? "");
  const focusId = query.get("job") ?? undefined;
  const editId = query.get("edit") ?? undefined;
  const [snapshot, setSnapshot] = useState(data);
  const [openId, setOpenId] = useState(focusId);
  const [draft, setDraft] = useState<Draft>();
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string>();
  const jobs = snapshot?.jobs ?? [];
  // Only the host makes these callable: a refreshed snapshot carries plain markers in their place.
  const actions = data?.actions;

  useEffect(() => setSnapshot(data), [data]);

  const edited = data?.jobs.find(({ id }) => id === editId);
  useEffect(() => {
    if (edited) setDraft({ source: edited });
    // Only the address asks for the form: fresh data must not open it again.
  }, [editId, edited?.id]);

  useEffect(() => {
    if (!focusId) return;

    setOpenId(focusId);
    document.getElementById(`cron-job-${focusId}`)?.scrollIntoView({ block: "center" });
  }, [focusId]);

  async function refresh() {
    if (!actions) return;

    setRefreshing(true);
    setError(undefined);

    try {
      setSnapshot(await actions.refresh());
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setRefreshing(false);
    }
  }

  const isFull = snapshot ? jobs.length >= snapshot.policy.maxJobs : false;
  const create = <Button disabled={!actions || isFull} onClick={() => setDraft({})}>Nuova automazione</Button>;

  return (
    <MicrofrontendFrame
      component={component}
      title="Automazioni"
      description="Richieste che l’agente esegue da solo, all’ora che scegli."
    >
      <div className="space-y-10">
        {!snapshot ? <Notice>Attiva il componente per vedere e creare le automazioni.</Notice> : null}
        {snapshot && !snapshot.listening ? (
          <Notice tone="warning">Le automazioni sono ferme. Ripartono quando il componente torna attivo.</Notice>
        ) : null}

        {draft ? (
          <JobForm
            key={`${draft.source?.id}/${draft.isCopy}`}
            source={draft.source}
            isCopy={draft.isCopy}
            names={jobs.filter(({ id }) => draft.isCopy || id !== draft.source?.id).map(({ name }) => name)}
            timezone={snapshot?.policy.defaultTimezone ?? "Europe/Rome"}
            output={snapshot?.policy.preferredOutputChannel ?? "telegram"}
            onSave={async (job) => {
              if (!actions) return;

              const { source, isCopy } = draft;
              setSnapshot(await (source && !isCopy ? actions.update(source.id, job) : actions.add(job)));
            }}
            onClose={() => setDraft(undefined)}
          />
        ) : null}

        {snapshot ? (
          <section aria-label="Elenco delle automazioni">
            {jobs.length ? (
              <>
                <div className="flex flex-wrap items-center justify-between gap-3 pb-2">
                  <p className="text-sm text-muted-foreground">{summary(jobs)}</p>
                  <div className="flex flex-wrap gap-2">
                    <Button variant="ghost" disabled={!actions || refreshing} onClick={() => void refresh()}>
                      {refreshing ? "Aggiornamento…" : "Aggiorna"}
                    </Button>
                    {draft ? null : create}
                  </div>
                </div>
                {isFull ? <Notice tone="warning">Hai raggiunto il limite di {snapshot.policy.maxJobs} automazioni. Eliminane una o alza il limite nelle impostazioni.</Notice> : null}
                {error ? <Notice tone="error">Aggiornamento non riuscito. {error}</Notice> : null}
                <ul className="divide-y">
                  {jobs.map((job) => (
                    <JobRow
                      key={job.id}
                      job={job}
                      open={openId === job.id}
                      actions={actions}
                      onToggle={() => setOpenId(openId === job.id ? undefined : job.id)}
                      onChange={setSnapshot}
                    >
                      <Button variant="outline" size="sm" disabled={!actions} onClick={() => setDraft({ source: job })}>
                        Modifica
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={!actions || isFull}
                        onClick={() => setDraft({ source: job, isCopy: true })}
                      >
                        Duplica
                      </Button>
                    </JobRow>
                  ))}
                </ul>
              </>
            ) : draft ? null : (
              <Empty title="Nessuna automazione" action={create}>
                Per esempio, un riassunto delle notizie ogni mattina o un promemoria ogni venerdì.
              </Empty>
            )}
          </section>
        ) : null}

        <ConfigurationEditor component={component} onSaveConfig={onSaveConfig} />
        <InstanceSummary component={component} />
      </div>
    </MicrofrontendFrame>
  );
}

function summary(jobs: readonly Cronjob[]): string {
  const active = jobs.filter(({ status }) => status === "active").length;
  const paused = jobs.length - active;
  const counts = [
    active && `${active} ${active === 1 ? "attiva" : "attive"}`,
    paused && `${paused} in pausa`,
  ];

  return counts.filter(Boolean).join(", ");
}

/** The live list for the chat: every automation with its switch, and the rest one tap away. */
function ChatJobs({ component, data, filter }: MicrofrontendProps<CronData> & { filter?: string }) {
  const [openId, setOpenId] = useState<string>();

  if (!data) return <p className="py-4 text-sm text-muted-foreground">Carico le automazioni…</p>;

  const needle = filter?.trim().toLowerCase();
  const jobs = data.jobs.filter((job) => !needle || job.name.toLowerCase().includes(needle));

  if (!jobs.length) {
    return <p className="py-4 text-sm text-muted-foreground">{needle ? "Nessuna automazione con questo nome." : "Nessuna automazione."}</p>;
  }

  return (
    <ul className="divide-y">
      {jobs.map((job) => (
        <JobRow
          key={job.id}
          job={job}
          open={openId === job.id}
          actions={data.actions}
          onToggle={() => setOpenId(openId === job.id ? undefined : job.id)}
        >
          <Button
            variant="outline"
            size="sm"
            onClick={() => { location.hash = `component/${encodeURIComponent(component.instanceId)}?job=${encodeURIComponent(job.id)}`; }}
          >
            Apri
          </Button>
        </JobRow>
      ))}
    </ul>
  );
}

/** Compact card shown inside chat answers. */
export function Chat(props: MicrofrontendProps<CronData>) {
  return <div className="px-5"><ChatJobs {...props} /></div>;
}

interface CronjobListArgs { filter?: string }

/** OpenUI component the model can place in an answer. */
const CronjobList = memo(function CronjobList({ args, ...props }: MicrofrontendProps<CronData> & { args: CronjobListArgs }) {
  return <ChatJobs {...props} filter={args.filter} />;
});

export const openui = [{ ...CRONJOB_OPENUI, component: CronjobList }];
