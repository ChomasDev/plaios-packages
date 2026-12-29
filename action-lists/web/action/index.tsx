"use client";

import { useState, type FormEvent } from "react";
import {
  Button,
  cn,
  ConfigurationEditor,
  Empty,
  Input,
  InstanceSummary,
  Label,
  MicrofrontendFrame,
  Notice,
  type MicrofrontendProps,
} from "@plaios/microfrontend";
import type { ListEdit, ListsDashboard } from "../../src/index.js";
import { maxItemLength, maxNameLength } from "../../src/manifest.js";

type List = ListsDashboard["lists"][number];
type Edit = (edit: ListEdit, listName: string, item: string) => Promise<boolean>;

export default function ListsPage({ component, data, onSaveConfig }: MicrofrontendProps<ListsDashboard>) {
  const [error, setError] = useState<string>();
  const [isSaving, setSaving] = useState(false);

  const edit: Edit = async (action, listName, item) => {
    if (!data?.actions || isSaving) return false;

    setSaving(true);
    setError(undefined);
    try {
      await data.actions.edit(action, listName, [item]);
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Non ho potuto salvare la modifica. Riprova.");
      return false;
    } finally {
      setSaving(false);
    }
  };

  return (
    <MicrofrontendFrame
      component={component}
      title="Liste personali"
      description="Spunta, aggiungi e togli qui, oppure chiedilo in chat. Le voci da fare compaiono anche nella pagina iniziale."
    >
      <div className="space-y-12">
        {error ? <Notice tone="error">{error}</Notice> : null}
        {data?.ownerConfigured ? <>
          {data.lists.length
            ? <div className="grid gap-x-14 gap-y-10 lg:grid-cols-2">{data.lists.map((list) => <ListSection key={list.listName} list={list} onEdit={edit} />)}</div>
            : <Empty title="Nessuna lista">Creane una qui sotto, oppure scrivi in chat “Aggiungi pane e latte alla spesa”.</Empty>}
          <NewList names={data.lists.map(({ listName }) => listName)} onEdit={edit} />
        </> : <Empty title="Manca il proprietario">Imposta AGENT_OS_USER_ID sul server per vedere qui le tue liste.</Empty>}
        <ConfigurationEditor component={component} onSaveConfig={onSaveConfig} />
        <InstanceSummary component={component} />
      </div>
    </MicrofrontendFrame>
  );
}

function ListSection({ list: { listName, open, completed }, onEdit }: { list: List; onEdit: Edit }) {
  const [text, setText] = useState("");

  const onAdd = async (event: FormEvent) => {
    event.preventDefault();
    if (text.trim() && await onEdit("add", listName, text)) setText("");
  };

  return (
    <section aria-label={listName} className="min-w-0">
      <h2 className="flex items-baseline justify-between gap-4 text-lg font-semibold tracking-[-0.015em]">
        <span className="min-w-0 break-words">{listName}</span>
        <span className="shrink-0 text-sm font-normal tracking-normal text-muted-foreground">{open.length ? `${open.length} da fare` : "Tutto fatto"}</span>
      </h2>
      <ul className="mt-2 divide-y">
        {open.map((item) => <ItemRow key={item} item={item} listName={listName} onEdit={onEdit} />)}
        <li>
          <form onSubmit={onAdd} className="flex items-center gap-3 py-1.5">
            <span aria-hidden="true" className="grid size-6 shrink-0 place-items-center text-xl leading-none text-muted-foreground">+</span>
            <input
              value={text}
              maxLength={maxItemLength}
              placeholder="Aggiungi"
              aria-label={`Aggiungi a ${listName}`}
              onChange={(event) => setText(event.target.value)}
              className="h-9 min-w-0 flex-1 bg-transparent outline-none placeholder:text-muted-foreground"
            />
            {text.trim() ? <Button type="submit" variant="ghost" size="sm">Aggiungi</Button> : null}
          </form>
        </li>
      </ul>
      {completed.length ? <details className="mt-1">
        <summary className="cursor-pointer py-1.5 text-sm text-muted-foreground hover:text-foreground">Fatte, {completed.length}</summary>
        <ul className="divide-y">
          {completed.map((item) => <ItemRow key={item} item={item} isDone listName={listName} onEdit={onEdit} />)}
        </ul>
      </details> : null}
    </section>
  );
}

function ItemRow({ item, isDone = false, listName, onEdit }: { item: string; isDone?: boolean; listName: string; onEdit: Edit }) {
  return (
    <li className="group flex items-start gap-3 py-2.5">
      <button
        type="button"
        aria-pressed={isDone}
        aria-label={isDone ? `Da rifare: ${item}` : `Fatto: ${item}`}
        onClick={() => void onEdit(isDone ? "reopen" : "complete", listName, item)}
        className="grid size-6 shrink-0 cursor-pointer place-items-center rounded-full border-[1.5px] border-foreground/40 text-transparent transition-colors hover:border-primary hover:text-primary aria-pressed:border-primary aria-pressed:bg-primary aria-pressed:text-primary-foreground"
      >
        <svg viewBox="0 0 24 24" aria-hidden="true" className="size-3.5 fill-none stroke-current stroke-3"><path d="M20 6 9 17l-5-5" /></svg>
      </button>
      <span className={cn("min-w-0 flex-1 break-words", isDone && "text-muted-foreground line-through")}>{item}</span>
      <button
        type="button"
        onClick={() => void onEdit("remove", listName, item)}
        aria-label={`Togli ${item}`}
        className="cursor-pointer text-sm text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 hover:text-destructive focus-visible:opacity-100 pointer-coarse:opacity-100"
      >Togli</button>
    </li>
  );
}

/** A list exists as long as it has something in it, so it starts from its first item. */
function NewList({ names, onEdit }: { names: string[]; onEdit: Edit }) {
  const [name, setName] = useState("");
  const [item, setItem] = useState("");
  const isKnown = names.some((known) => known.toLowerCase() === name.trim().toLowerCase());

  const onCreate = async (event: FormEvent) => {
    event.preventDefault();
    if (!await onEdit("add", name, item)) return;

    setName("");
    setItem("");
  };

  return (
    <form onSubmit={onCreate} className="max-w-2xl">
      <h2 className="text-lg font-semibold tracking-[-0.015em]">Nuova lista</h2>
      <div className="mt-3 grid items-end gap-3 sm:grid-cols-[1fr_1fr_auto]">
        <div className="space-y-1.5">
          <Label htmlFor="lists-name">Nome</Label>
          <Input id="lists-name" value={name} maxLength={maxNameLength} placeholder="Es. Spesa" onChange={(event) => setName(event.target.value)} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="lists-item">Prima voce</Label>
          <Input id="lists-item" value={item} maxLength={maxItemLength} placeholder="Es. Pane" onChange={(event) => setItem(event.target.value)} />
        </div>
        <Button type="submit" disabled={!name.trim() || !item.trim()}>{isKnown ? "Aggiungi" : "Crea"}</Button>
      </div>
    </form>
  );
}
