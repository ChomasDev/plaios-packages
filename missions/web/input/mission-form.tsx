import { Button, Input, Notice, Select, Switch, Textarea } from "@plaios/microfrontend";
import { useState, type FormEvent } from "react";
import type { MissionPlan, MissionView, Operation } from "../../src/contracts.js";

const fieldStyle = "grid min-w-0 content-start gap-1.5 text-sm font-medium";
const hintStyle = "text-sm leading-6 font-normal text-muted-foreground";

interface FormProps {
  operations: Operation[];
  missions: MissionView[];
  eventsEnabled: boolean;
  busy: boolean;
  onCreate(plan: MissionPlan): Promise<boolean>;
}

function operationKey(entry: Operation) {
  return [entry.capabilityId, entry.action].filter(Boolean).join(":");
}

// Derive the available shortcuts from the operation's public fields, regardless of provider.
function editorFor({ fields, action }: Operation) {
  if (fields.length === 2 && fields.includes("listName") && fields.includes("items")) {
    if (action === "show") return "singleList";
    if (action === "list") return "allLists";
  }

  if (fields.includes("threadId") && action === "read_thread") return "thread";

  return "json";
}

function operationLabel(entry: Operation) {
  const editor = editorFor(entry);
  if (editor === "singleList") return "Leggi una lista";
  if (editor === "allLists") return "Consulta tutte le liste";
  if (editor === "thread") return "Leggi una conversazione";

  return operationKey(entry);
}

function parseArguments(raw: string): Record<string, unknown> {
  const values = JSON.parse(raw);

  if (!values || typeof values !== "object" || Array.isArray(values) || "action" in values) {
    throw new Error("Inserisci un oggetto JSON senza il campo «action». L’azione è già selezionata.");
  }

  return values;
}

function readStep(form: FormData, id: number, operations: Operation[]) {
  const field = (key: string) => String(form.get(`${id}-${key}`) ?? "");
  const entry = operations.find((item) => operationKey(item) === field("operation"));

  if (!entry) {
    throw new Error("Scegli un’operazione disponibile.");
  }

  const args = form.has(`${id}-list`)
    ? { listName: field("list"), items: null }
    : form.has(`${id}-thread`)
      ? { threadId: field("thread") }
      : parseArguments(field("args"));
  const value = field("equals");
  const kind = field("type");
  const equals = kind === "boolean" ? value === "true" : kind === "number" ? Number(value) : value;

  return {
    capabilityId: entry.capabilityId,
    title: field("title"),
    inputJson: JSON.stringify({ ...args, action: entry.action }),
    path: field("path"),
    equals,
  };
}

export function MissionForm({ operations, missions, eventsEnabled, busy, onCreate }: FormProps) {
  const [steps, setSteps] = useState([0]);
  const [wait, setWait] = useState(false);
  const [error, setError] = useState("");
  const dependencies = missions.filter(({ status }) =>
    !["failed", "expired", "cancelled", "uncertain"].includes(status),
  );

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    const deadline = String(values.get("deadline") ?? "");
    setError("");

    try {
      const created = await onCreate({
        goal: String(values.get("goal")),
        deadline: deadline ? new Date(deadline).toISOString() : null,
        steps: steps.map((id) => readStep(values, id, operations)),
        dependsOn: values.getAll("dependency").map(String),
        waitFor: wait ? {
          type: String(values.get("event")),
          source: String(values.get("source")),
          correlationId: String(values.get("correlation")),
        } : null,
      });

      if (!created) return;

      form.reset();
      setWait(false);
      setSteps([steps.at(-1)! + 1]);
    } catch (reason) {
      if (reason instanceof SyntaxError) setError("Controlla la sintassi dei parametri JSON.");
      else if (reason instanceof RangeError) setError("Controlla la data e l’ora di scadenza.");
      else setError(reason instanceof Error ? reason.message : "Controlla i dati della missione.");
    }
  }

  return (
    <form className="space-y-6" onSubmit={(event) => void submit(event)}>
      <div className="grid gap-5 sm:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <label className={fieldStyle}>
          Obiettivo
          <Input required name="goal" maxLength={180} placeholder="Controlla la spesa per la cena" />
        </label>
        <label className={fieldStyle}>
          Scadenza
          <Input name="deadline" type="datetime-local" />
          <span className={hintStyle}>Se lasci vuoto, tra un’ora.</span>
        </label>
      </div>

      <div className="divide-y border-y">
        {steps.map((id, index) => (
          <Step
            key={id}
            id={id}
            number={index + 1}
            operations={operations}
            remove={steps.length > 1 ? () => setSteps(steps.filter((key) => key !== id)) : undefined}
          />
        ))}
      </div>
      <Button
        size="sm"
        variant="outline"
        disabled={steps.length >= 8}
        onClick={() => setSteps([...steps, steps.at(-1)! + 1])}
      >
        Aggiungi un passo
      </Button>

      {dependencies.length > 0 && (
        <details>
          <summary className="w-fit rounded-md text-sm font-medium">Attendi il completamento di altre missioni</summary>
          <div className="mt-2">
            {dependencies.map(({ id, goal }) => (
              <label key={id} className="flex min-h-9 items-center gap-3 py-1 text-[15px] leading-6 [overflow-wrap:anywhere]">
                <input className="size-4 shrink-0 accent-primary" type="checkbox" name="dependency" value={id} />
                {goal}
              </label>
            ))}
          </div>
        </details>
      )}

      {eventsEnabled && (
        <label className="flex w-fit items-center gap-3 text-sm font-medium">
          <Switch checked={wait} onChange={setWait} />
          Avvia dopo un evento
        </label>
      )}
      {wait && (
        <fieldset className="grid min-w-0 gap-5 sm:grid-cols-3">
          <legend className="sr-only">Evento da attendere</legend>
          <label className={fieldStyle}>Tipo di evento<Input name="event" required placeholder="source.updated" /></label>
          <label className={fieldStyle}>Origine<Input name="source" required placeholder="input:example" /></label>
          <label className={fieldStyle}>ID di correlazione<Input name="correlation" required placeholder="item-42" /></label>
        </fieldset>
      )}
      {error && <Notice tone="error">{error}</Notice>}
      <Button type="submit" size="lg" disabled={busy}>{busy ? "Attendi…" : "Crea missione"}</Button>
    </form>
  );
}

function Step({ id, number, operations, remove }: {
  id: number;
  number: number;
  operations: Operation[];
  remove?: () => void;
}) {
  const [selected, setSelected] = useState(operationKey(operations[0]!));
  const entry = operations.find((item) => operationKey(item) === selected) ?? operations[0]!;

  return (
    <fieldset className="min-w-0 space-y-5 py-6">
      <legend className="sr-only">Passo {number}</legend>
      <div className="flex min-h-8 items-center justify-between gap-3">
        <h3 className="text-[15px] font-semibold">Passo {number}</h3>
        {remove && (
          <Button size="sm" variant="ghost" aria-label={`Rimuovi il passo ${number}`} onClick={remove}>Rimuovi</Button>
        )}
      </div>
      <label className={fieldStyle}>
        Operazione
        <Select
          name={`${id}-operation`}
          value={operationKey(entry)}
          onChange={(event) => setSelected(event.target.value)}
        >
          {operations.map((operation) => (
            <option key={operationKey(operation)} value={operationKey(operation)}>
              {operationLabel(operation)}{editorFor(operation) !== "json" && ` · ${operation.capabilityId}`}
            </option>
          ))}
        </Select>
        <span className={hintStyle}>
          {entry.retrySafe
            ? "Se il controllo non riesce, la missione può riprovare."
            : "Serve la tua approvazione. L’operazione parte al massimo una volta."}
        </span>
      </label>
      <Arguments key={operationKey(entry)} id={id} entry={entry} />
    </fieldset>
  );
}

function Arguments({ id, entry }: { id: number; entry: Operation }) {
  const editor = editorFor(entry);
  const list = editor === "singleList";
  const thread = editor === "thread";
  const [kind, setKind] = useState(list ? "number" : "string");

  return (
    <>
      {list ? (
        <label className={fieldStyle}>Nome della lista<Input name={`${id}-list`} required placeholder="Spesa" /></label>
      ) : thread ? (
        <label className={fieldStyle}>ID della conversazione<Input name={`${id}-thread`} required /></label>
      ) : (
        <label className={fieldStyle}>
          Parametri (JSON)
          <Textarea
            className="font-mono text-[13px]"
            required
            spellCheck={false}
            name={`${id}-args`}
            defaultValue={editor === "allLists" ? '{"listName":null,"items":null}' : "{}"}
          />
          {entry.fields.length > 0 && (
            <span className={hintStyle}>Campi disponibili: {entry.fields.join(", ")}</span>
          )}
        </label>
      )}
      <label className={fieldStyle}>
        Che cosa vuoi verificare?
        <Input
          name={`${id}-title`}
          required
          maxLength={100}
          defaultValue={list ? "Controlla le voci ancora da completare" : editor === "json" ? "" : operationLabel(entry)}
          placeholder="Descrivi il risultato atteso"
        />
      </label>
      <div className="grid gap-5 sm:grid-cols-3">
        <label className={fieldStyle}>
          Campo del risultato
          <Input
            required
            name={`${id}-path`}
            className="font-mono text-sm"
            defaultValue={list ? "open.length" : ""}
            placeholder={thread ? "data.tests.passed" : "status"}
          />
        </label>
        <label className={fieldStyle}>
          Tipo di valore
          <Select name={`${id}-type`} value={kind} onChange={(event) => setKind(event.target.value)}>
            <option value="string">Testo</option>
            <option value="number">Numero</option>
            <option value="boolean">Vero o falso</option>
          </Select>
        </label>
        <label className={fieldStyle}>
          Valore atteso
          {kind === "boolean" ? (
            <Select name={`${id}-equals`}>
              <option value="true">Vero</option>
              <option value="false">Falso</option>
            </Select>
          ) : (
            <Input
              key={kind}
              name={`${id}-equals`}
              required
              type={kind === "number" ? "number" : "text"}
              defaultValue={list && kind === "number" ? "0" : ""}
              step="any"
            />
          )}
        </label>
      </div>
      {list && <p className={hintStyle}>Con il valore 0 il passo è verificato quando la lista non ha più voci da completare.</p>}
    </>
  );
}
