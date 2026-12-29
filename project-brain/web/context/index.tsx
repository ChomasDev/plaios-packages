"use client";

import { useEffect, useState } from "react";
import {
  Button,
  ConfigurationEditor,
  Empty,
  Input,
  MicrofrontendFrame,
  Notice,
  Segmented,
  Select,
  cn,
  type MicrofrontendProps,
} from "@plaios/microfrontend";
import type { ProjectDashboard, ProjectInput } from "../../src/index.js";
import type { BranchTurns, Snapshot } from "../../src/view.js";
import { EntryForm, request } from "./form.js";

type View = typeof viewNames[number];
type Note = Snapshot["entries"][number];

const viewNames = ["Notes", "Reminders", "Topics"] as const;
const views = { Notes: "Note", Reminders: "Promemoria", Topics: "Argomenti" };
const kinds = { fact: "Fatto", decision: "Decisione", reminder: "Promemoria" };
const statuses: Record<string, string> = { active: "attivo", paused: "in pausa", cooldown: "in attesa", expired: "scaduto" };
const articles = { fact: "il fatto", decision: "la decisione", reminder: "il promemoria", topic: "l’argomento" };

const day = new Intl.DateTimeFormat("it-IT", { dateStyle: "medium" });
const moment = new Intl.DateTimeFormat("it-IT", { dateStyle: "medium", timeStyle: "short" });

const noteStyle = "text-sm leading-6 text-muted-foreground";
const rowStyle = "flex flex-wrap items-start justify-between gap-x-10 gap-y-3 py-5";

function ReminderDetails({ entry }: { entry: Note }) {
  const next = entry.lastShown && entry.cooldownHours
    ? new Date(Date.parse(entry.lastShown) + entry.cooldownHours * 3_600_000) : undefined;

  return (
    <p className={noteStyle}>
      Quando scrivi “{entry.trigger}” ·{" "}
      <span className={cn(entry.status === "active" && "text-success")}>
        {entry.status === "cooldown" && next
          ? "di nuovo pronto il " + moment.format(next)
          : statuses[entry.status] ?? "stato non disponibile"}
      </span>
      {entry.expiresAt && <> · scade il {day.format(new Date(entry.expiresAt))}</>}
    </p>
  );
}

function Remove({ item, onRemove }: { item: keyof typeof articles; onRemove(): void }) {
  const [confirm, setConfirm] = useState(false);

  if (!confirm) {
    return <Button className="max-sm:first:-ml-3" variant="ghost" size="sm" onClick={() => setConfirm(true)}>Elimina</Button>;
  }

  return (
    <>
      <Button variant="destructive" size="sm" onClick={onRemove}>
        Elimina {articles[item]} per sempre
      </Button>
      <Button variant="ghost" size="sm" onClick={() => setConfirm(false)}>Annulla</Button>
    </>
  );
}

export default function ProjectBrainPage({
  component,
  data,
  onSaveConfig,
}: MicrofrontendProps<ProjectDashboard>) {
  const [snapshot, setSnapshot] = useState(data?.snapshot);
  const [view, setView] = useState<View>("Notes");
  const [project, setProject] = useState("");
  const [query, setQuery] = useState("");
  const [adding, setAdding] = useState(false);
  const [expanded, setExpanded] = useState<{ id: string; turns: BranchTurns }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const actions = data?.actions;

  useEffect(() => {
    setSnapshot(data?.snapshot);
    setExpanded(undefined);
  }, [data?.snapshot]);

  async function perform(task: () => Promise<void>) {
    setError(undefined);
    setNotice(undefined);
    setBusy(true);

    try {
      await task();
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : "";

      if (message === "expiresAt must be a valid future timestamp.") {
        setError("Scegli una data di scadenza futura.");
      } else if (message.startsWith("Use 1–") && message.includes("without credentials")) {
        setError("Verifica la lunghezza dei campi e rimuovi eventuali credenziali.");
      } else {
        setError("Operazione non riuscita. Aggiorna la memoria del progetto e riprova.");
      }
    } finally {
      setBusy(false);
    }
  }

  const projects = snapshot?.projects.map((item) => item.name) ?? [];
  const selected = projects.includes(project) ? project : "";
  const needle = query.trim().toLocaleLowerCase();
  const matches = (name: string | null, content: string) =>
    (!selected || name === selected) &&
    [name, content].join(" ").toLocaleLowerCase().includes(needle);
  const notes = snapshot?.entries.filter((note) =>
    matches(note.project, [note.text, note.trigger].join(" ")),
  ) ?? [];
  const topics = snapshot?.branches.filter((topic) => matches(topic.project, topic.title)) ?? [];
  const filtered = notes.filter((note) => (note.kind === "reminder") === (view === "Reminders"));
  const counts = {
    Notes: notes.filter((note) => note.kind !== "reminder").length,
    Reminders: notes.filter((note) => note.kind === "reminder").length,
    Topics: topics.length,
  };

  function edit(input: ProjectInput) {
    if (!actions) return;

    void perform(async () => {
      const next = await actions.edit(input);
      setSnapshot(next);

      if (["fact", "decision", "remind"].includes(input.action)) {
        setAdding(false);
        setQuery("");
        setView(input.action === "remind" ? "Reminders" : "Notes");
        setProject(input.project ?? "");
      }

      if (expanded?.id === input.id) setExpanded(undefined);

      setNotice(input.action === "forget" ? "Voce eliminata da Project Brain." : "Modifica salvata.");
    });
  }

  function showTopic(id: string) {
    if (expanded?.id === id) return setExpanded(undefined);

    if (actions) {
      void perform(async () => {
        setExpanded({ id, turns: await actions.open(id) });
      });
    }
  }

  const isEmpty = snapshot ? !snapshot.entries.length && !snapshot.branches.length : true;

  return (
    <MicrofrontendFrame
      component={component}
      title="Project Brain"
      description="Fatti, decisioni e promemoria di ogni progetto, da ritrovare quando ne riparli."
      actions={actions && snapshot && (
        <>
          <Button variant="ghost" disabled={busy} onClick={() => void perform(async () => {
            setSnapshot(await actions.refresh());
            setExpanded(undefined);
            setNotice("Memoria aggiornata.");
          })}>Aggiorna</Button>
          <Button variant={adding ? "outline" : "default"} disabled={busy} onClick={() => setAdding(!adding)} aria-expanded={adding}>
            {adding ? "Chiudi" : "Nuova voce"}
          </Button>
        </>
      )}
    >
      <div className="space-y-10 [overflow-wrap:anywhere]">
        {error && <Notice tone="error">{error}</Notice>}
        <span className="sr-only" role="status">{busy ? "Aggiornamento in corso" : notice}</span>
        {!actions || !snapshot ? (
          <Notice role="status">Configura l’utente web in PLAIOS per gestire la memoria dei progetti.</Notice>
        ) : (
          <>
            {adding && (
              <EntryForm
                project={selected}
                projects={projects}
                busy={busy}
                reminder={view === "Reminders"}
                onClose={() => setAdding(false)}
                onSave={edit}
              />
            )}

            <fieldset disabled={busy} className="min-w-0 space-y-4" aria-busy={busy}>
              <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
                <Segmented
                  label="Tipo di voce"
                  value={view}
                  options={viewNames.map((value) => ({
                    value,
                    label: <>{views[value]} <span className="font-normal tabular-nums">{counts[value]}</span></>,
                  }))}
                  onChange={(next) => setView(next)}
                />
                {!isEmpty && (
                  <div className="flex min-w-0 flex-1 basis-72 flex-wrap justify-end gap-2">
                    {projects.length > 0 && (
                      <Select
                        className="w-auto max-w-full flex-1 basis-36 sm:max-w-52"
                        aria-label="Filtra per progetto"
                        value={selected}
                        onChange={(event) => setProject(event.target.value)}
                      >
                        <option value="">Tutti i progetti</option>
                        {projects.map((name) => <option key={name}>{name}</option>)}
                      </Select>
                    )}
                    <Input
                      className="flex-1 basis-40 sm:max-w-72"
                      type="search"
                      aria-label="Cerca nella memoria"
                      placeholder="Cerca"
                      value={query}
                      onChange={(event) => setQuery(event.target.value)}
                    />
                  </div>
                )}
              </div>

              {!counts[view] && (needle || selected ? (
                <Empty
                  title={`Nessun risultato in «${views[view]}»`}
                  action={(
                    <Button variant="outline" size="sm" onClick={() => {
                      setQuery("");
                      setProject("");
                    }}>Azzera filtri</Button>
                  )}
                />
              ) : (
                <EmptyView view={view} onAdd={adding ? undefined : () => setAdding(true)} />
              ))}

              <div className="divide-y">
                {view !== "Topics" && filtered.map((note) => (
                  <article key={note.id} className={rowStyle}>
                    <div className="min-w-0 flex-1 basis-72 space-y-1">
                      <p className="max-w-[70ch] text-[15px] leading-6">{note.text}</p>
                      {note.kind === "reminder" && <ReminderDetails entry={note} />}
                      <p className={noteStyle}>
                        {note.project ?? "Tutti i progetti"}
                        {note.kind !== "reminder" && ` · ${kinds[note.kind]}`}
                        {" · "}<time dateTime={note.createdAt}>{day.format(new Date(note.createdAt))}</time>
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {note.kind === "reminder" && note.status !== "expired" && (
                        <Button variant="outline" size="sm" onClick={() =>
                          edit(request(note.status === "paused" ? "resume" : "pause", note.id))
                        }>{note.status === "paused" ? "Riprendi" : "Metti in pausa"}</Button>
                      )}
                      <Remove item={note.kind} onRemove={() => edit(request("forget", note.id))} />
                    </div>
                  </article>
                ))}

                {view === "Topics" && topics.map((topic) => (
                  <article key={topic.id} className={rowStyle}>
                    <div className="min-w-0 flex-1 basis-72">
                      <button
                        type="button"
                        className="rounded-sm text-left text-[15px] leading-6 font-medium outline-none hover:text-primary focus-visible:outline-2 focus-visible:outline-ring"
                        aria-expanded={expanded?.id === topic.id}
                        onClick={() => showTopic(topic.id)}
                      >
                        {topic.title}
                      </button>
                      <p className={noteStyle}>
                        {topic.project && topic.project + " · "}
                        {topic.count} {topic.count === 1 ? "scambio" : "scambi"}
                        {" · "}<time dateTime={topic.updatedAt}>{day.format(new Date(topic.updatedAt))}</time>
                      </p>
                      {expanded?.id === topic.id && (
                        <ol className="mt-4 max-w-[70ch] space-y-5 text-[15px] leading-6">
                          {expanded.turns.map((turn) => (
                            <li key={turn.at}>
                              <p className="font-medium">{turn.question}</p>
                              <p>{turn.answer}</p>
                              <time className={noteStyle} dateTime={turn.at}>{moment.format(new Date(turn.at))}</time>
                            </li>
                          ))}
                          {!expanded.turns.length && <li>Non ci sono più estratti. Aggiorna l’elenco.</li>}
                        </ol>
                      )}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <Button variant="outline" size="sm" onClick={() => showTopic(topic.id)}>
                        {expanded?.id === topic.id ? "Chiudi" : "Rileggi"}
                      </Button>
                      <Remove item="topic" onRemove={() => edit(request("forget", topic.id))} />
                    </div>
                  </article>
                ))}
              </div>
            </fieldset>
          </>
        )}

        <details>
          <summary className="w-fit rounded-md text-sm font-medium text-muted-foreground hover:text-foreground">
            Limiti del contesto e della cronologia
          </summary>
          <div className="mt-6 max-w-4xl">
            <ConfigurationEditor component={component} onSaveConfig={onSaveConfig} />
          </div>
        </details>
      </div>
    </MicrofrontendFrame>
  );
}

function EmptyView({ view, onAdd }: { view: View; onAdd?: () => void }) {
  if (view === "Topics") {
    return (
      <Empty title="Nessun argomento">
        Qui ritrovi le parti delle conversazioni che trattano lo stesso argomento.
      </Empty>
    );
  }

  const notes = view === "Notes";

  return (
    <Empty
      title={notes ? "Nessuna nota" : "Nessun promemoria"}
      action={onAdd && (
        <Button variant="outline" size="sm" onClick={onAdd}>{notes ? "Aggiungi nota" : "Aggiungi promemoria"}</Button>
      )}
    >
      {notes
        ? "Salva un fatto o una decisione: l’agente li ritrova quando riparli del progetto."
        : "Scegli le parole che faranno comparire il promemoria in chat."}
    </Empty>
  );
}
