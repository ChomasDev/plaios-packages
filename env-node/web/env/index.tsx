"use client";

import {
  Button,
  ConfigurationEditor,
  Empty,
  Input,
  InstanceSummary,
  Label,
  MicrofrontendFrame,
  Notice,
  type MicrofrontendProps,
} from "@plaios/microfrontend";
import { useEffect, useId, useState } from "react";
import type { EnvironmentMicrofrontendData, EnvironmentVariableDto } from "../../src/index.js";
import { isEnvironmentKey, isManagedKey, isReservedKey } from "../../src/keys.js";

type Props = MicrofrontendProps<EnvironmentMicrofrontendData>;
type Status = { tone: "success" | "error"; text: string };

const SOURCES = {
  process: "Le variabili arrivano dal processo e qui si possono solo contare.",
  dotenv: "I valori sono nel file .env.",
  composite: "I valori sono nel file .env. Quelli del processo hanno la precedenza e restano di sola lettura.",
  map: "I valori sono in memoria e di sola lettura.",
};

export default function EnvironmentMicrofrontend(props: Props) {
  return <EnvironmentPanel key={props.component.instanceId} {...props} />;
}

function EnvironmentPanel({ component, data, onSaveConfig }: Props) {
  const [rows, setRows] = useState(data?.variables ?? []);
  const [drafts, setDrafts] = useState(new Map<string, string>());
  const [adding, setAdding] = useState(false);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<Status>();

  useEffect(() => setRows(data?.variables ?? []), [data?.variables]);

  const variables = rows.filter(({ key }) => isManagedKey(key));
  const pending = variables.flatMap(({ key, source }) => {
    const value = drafts.get(key);

    return source !== "process" && value?.trim() ? [[key, value]] : [];
  });

  function changeDraft(key: string, value?: string) {
    setDrafts((current) => {
      const next = new Map(current);

      if (value === undefined) next.delete(key);
      else next.set(key, value);

      return next;
    });
  }

  /** Resolves to whether the values were saved. */
  async function save(changes: Record<string, string>): Promise<boolean> {
    if (!data?.update || saving) return false;

    setSaving(true);
    setStatus(undefined);

    try {
      setRows(await data.update(changes));
      setStatus({ tone: "success", text: "Salvato. Ricarica i componenti per applicare le modifiche." });

      return true;
    } catch {
      setStatus({
        tone: "error",
        text: "Salvataggio non riuscito. Controlla che il file e le variabili siano modificabili e riprova.",
      });

      return false;
    } finally {
      setSaving(false);
    }
  }

  async function saveDrafts() {
    if (pending.length && await save(Object.fromEntries(pending))) setDrafts(new Map());
  }

  return (
    <MicrofrontendFrame
      component={component}
      title="Variabili d’ambiente"
      description="Chiavi e valori riservati dei componenti. Restano sul server e qui non vengono mai mostrati."
    >
      <div className="space-y-10">
        {data ? (
          <section aria-label="Variabili" className="min-w-0">
            <div className="flex flex-wrap items-center justify-between gap-3 pb-2">
              <p className="min-w-0 flex-1 basis-64 text-sm leading-6 text-muted-foreground">{summary(data, variables)}</p>
              {data.update && !adding ? (
                <Button variant="outline" onClick={() => setAdding(true)}>Aggiungi variabile</Button>
              ) : null}
            </div>

            {adding ? (
              <NewVariable
                variables={variables}
                saving={saving}
                onSave={async (key, value) => {
                  if (await save({ [key]: value })) setAdding(false);
                }}
                onClose={() => setAdding(false)}
              />
            ) : null}

            {variables.length ? (
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  void saveDrafts();
                }}
              >
                <ul className="divide-y">
                  {variables.map((variable) => (
                    <VariableRow
                      key={variable.key}
                      variable={variable}
                      editable={Boolean(data.update) && variable.source !== "process"}
                      disabled={saving}
                      draft={drafts.get(variable.key)}
                      onChange={(value) => changeDraft(variable.key, value)}
                    />
                  ))}
                </ul>
                {pending.length ? (
                  <div className="sticky bottom-0 flex flex-wrap items-center justify-between gap-3 border-t bg-background py-3">
                    <p className="text-sm text-muted-foreground">
                      {pending.length === 1 ? "1 valore da salvare" : `${pending.length} valori da salvare`}
                    </p>
                    <Button type="submit" disabled={saving}>{saving ? "Salvataggio…" : "Salva modifiche"}</Button>
                  </div>
                ) : null}
              </form>
            ) : null}

            {!variables.length && data.update && !adding ? (
              <Empty title="Nessuna variabile">Aggiungi la prima, per esempio la chiave di un servizio.</Empty>
            ) : null}

            <div role="status">{status ? <Notice tone={status.tone} className="pt-3">{status.text}</Notice> : null}</div>
          </section>
        ) : (
          <Notice>Attiva il componente per vedere le variabili.</Notice>
        )}

        {component.fields?.length ? <ConfigurationEditor component={component} onSaveConfig={onSaveConfig} /> : null}
        <InstanceSummary component={component} />
      </div>
    </MicrofrontendFrame>
  );
}

interface NewVariableProps {
  variables: readonly EnvironmentVariableDto[];
  saving: boolean;
  onSave(key: string, value: string): Promise<void>;
  onClose(): void;
}

function NewVariable({ variables, saving, onSave, onClose }: NewVariableProps) {
  const [name, setName] = useState("");
  const [value, setValue] = useState("");
  const id = useId();
  const key = name.trim();
  const issue = nameIssue(key, variables);
  const ready = Boolean(key && value.trim() && !issue);

  return (
    <form
      aria-label="Nuova variabile"
      className="@container max-w-3xl space-y-4 pt-2 pb-8"
      onSubmit={(event) => {
        event.preventDefault();

        if (ready) void onSave(key, value);
      }}
    >
      <div className="grid gap-4 @lg:grid-cols-2">
        <div className="min-w-0 space-y-1.5">
          <Label htmlFor={`${id}-name`} className="block">Nome</Label>
          <Input
            id={`${id}-name`}
            autoFocus
            aria-invalid={Boolean(issue)}
            aria-describedby={issue ? `${id}-issue` : undefined}
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="NOME_VARIABILE"
            spellCheck={false}
            autoComplete="off"
            autoCapitalize="none"
            disabled={saving}
            className="font-mono"
          />
          {issue ? <p id={`${id}-issue`} role="status" className="text-sm text-destructive">{issue}</p> : null}
        </div>
        <div className="min-w-0 space-y-1.5">
          <Label htmlFor={`${id}-value`} className="block">Valore</Label>
          <Input
            id={`${id}-value`}
            type="password"
            autoComplete="new-password"
            value={value}
            onChange={(event) => setValue(event.target.value)}
            disabled={saving}
          />
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={saving || !ready}>{saving ? "Salvataggio…" : "Aggiungi"}</Button>
        <Button variant="ghost" disabled={saving} onClick={onClose}>Annulla</Button>
      </div>
    </form>
  );
}

interface VariableRowProps {
  variable: EnvironmentVariableDto;
  /** The new value while the row is open for editing. */
  draft?: string;
  editable: boolean;
  disabled: boolean;
  onChange(value?: string): void;
}

function VariableRow({ variable, draft, editable, disabled, onChange }: VariableRowProps) {
  const editing = editable && draft !== undefined;

  return (
    <li className="flex min-h-14 flex-wrap items-center justify-between gap-x-6 gap-y-2 py-2.5">
      <div className="min-w-0 flex-1 basis-52">
        <code className="block font-mono text-sm font-medium [overflow-wrap:anywhere]">{variable.key}</code>
        <span className={variable.isSet ? "text-sm text-muted-foreground" : "text-sm text-warning"}>{stateOf(variable)}</span>
      </div>
      {editing ? (
        <div className="flex min-w-0 flex-1 basis-64 gap-2">
          <Input
            autoFocus
            aria-label={"Nuovo valore per " + variable.key}
            type="password"
            autoComplete="new-password"
            value={draft}
            placeholder="Nuovo valore"
            disabled={disabled}
            onChange={(event) => onChange(event.target.value)}
          />
          <Button variant="ghost" className="h-10" disabled={disabled} onClick={() => onChange()}>Annulla</Button>
        </div>
      ) : null}
      {editable && !editing ? (
        <Button variant="outline" size="sm" disabled={disabled} aria-label={`${variable.isSet ? "Cambia" : "Imposta"} ${variable.key}`} onClick={() => onChange("")}>
          {variable.isSet ? "Cambia" : "Imposta"}
        </Button>
      ) : null}
    </li>
  );
}

function stateOf({ isSet, source }: EnvironmentVariableDto): string {
  if (source === "process") return isSet ? "Configurata dal processo" : "Vuota nel processo";

  return isSet ? "Configurata" : "Da configurare";
}

function summary(data: EnvironmentMicrofrontendData, variables: readonly EnvironmentVariableDto[]): string {
  if (!variables.length && !data.update) {
    return `${data.configuredCount} ${data.configuredCount === 1 ? "variabile configurata" : "variabili configurate"}. ${SOURCES[data.source]}`;
  }

  if (!variables.length) return SOURCES[data.source];

  const configured = variables.filter(({ isSet }) => isSet).length;

  return `${configured} di ${variables.length} configurate. ${SOURCES[data.source]}`;
}

function nameIssue(key: string, variables: readonly EnvironmentVariableDto[]): string | undefined {
  if (!key) return undefined;

  if (isReservedKey(key)) return "Questo nome è riservato al sistema.";

  if (!isEnvironmentKey(key)) return "Usa lettere, numeri e trattini bassi. Il nome non può iniziare con un numero.";

  if (variables.some((variable) => variable.key === key)) return "Questo nome è già nell’elenco.";

  return undefined;
}
