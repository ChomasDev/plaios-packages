"use client";

import {
  Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle,
  ConfigurationEditor, InstanceSummary, MicrofrontendFrame, type MicrofrontendProps,
} from "@plaios/microfrontend";
import { useEffect, useId, useState } from "react";
import type { EnvironmentMicrofrontendData, EnvironmentVariableDto } from "../../src/index.js";
import { isEnvironmentKey, isManagedKey, isReservedKey } from "../../src/keys.js";

type Props = MicrofrontendProps<EnvironmentMicrofrontendData>;

const sources = {
  process: "Processo",
  dotenv: "File .env",
  composite: "Più sorgenti",
  map: "Memoria",
  unset: "Esempio",
};

const inputClass = "h-10 min-w-0 w-full border bg-background px-3 font-mono text-xs focus:border-ring disabled:opacity-60";

export default function EnvironmentMicrofrontend(props: Props) {
  return <EnvironmentPanel key={props.component.instanceId} {...props} />;
}

function EnvironmentPanel({ component, data, onSaveConfig }: Props) {
  const [rows, setRows] = useState(data?.variables ?? []);
  const [drafts, setDrafts] = useState(new Map<string, string>());
  const [newKey, setNewKey] = useState("");
  const [newValue, setNewValue] = useState("");
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState("");
  const issueId = useId();

  useEffect(() => setRows(data?.variables ?? []), [data?.variables]);

  const variables = rows.filter(({ key }) => isManagedKey(key));
  const configured = variables.filter(({ isSet }) => isSet).length;
  const key = newKey.trim();
  const issue = nameIssue(key, variables);
  const pending = variables.flatMap(({ key, source }) => {
    const value = drafts.get(key);

    return source !== "process" && value?.trim() ? [[key, value]] : [];
  });

  async function save(mode: "add" | "edit") {
    if (!data?.update || saving) return;

    if (mode === "add" && (issue || !key || !newValue.trim())) return;

    if (mode === "edit" && !pending.length) return;

    setSaving(true);
    setStatus("Salvataggio in corso…");

    try {
      const changes = mode === "add" ? { [key]: newValue } : Object.fromEntries(pending);
      setRows(await data.update(changes));

      if (mode === "add") {
        setNewKey("");
        setNewValue("");
      } else {
        setDrafts(new Map());
      }

      setStatus("Salvato. Ricarica il runtime per applicare le modifiche.");
    } catch {
      setStatus("Salvataggio non riuscito. Controlla che il file e le variabili siano modificabili e riprova.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <MicrofrontendFrame
      component={component}
      title="Variabili d’ambiente"
      description="I valori salvati restano sul server. Qui puoi controllare quali variabili sono configurate."
    >
      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_340px]">
        <div className="min-w-0 space-y-5">
          <Card>
            <CardHeader>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <CardTitle>Variabili</CardTitle>
                {data && <Badge variant={data.update ? "success" : "outline"}>{sources[data.source]}</Badge>}
              </div>
              <CardDescription>
                {data?.update
                  ? "Lascia vuoto un campo per conservare il valore attuale. Le variabili del processo sono di sola lettura."
                  : "Questa sorgente è di sola lettura."}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              {data?.update && (
                <form
                  onSubmit={(event) => { event.preventDefault(); void save("add"); }}
                  className="grid gap-2 border bg-muted/15 p-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)_auto]"
                >
                  <input
                    aria-label="Nome della nuova variabile"
                    aria-invalid={Boolean(issue)}
                    aria-describedby={issue ? issueId : undefined}
                    value={newKey}
                    onChange={(event) => setNewKey(event.target.value)}
                    placeholder="NOME_VARIABILE"
                    spellCheck={false}
                    autoComplete="off"
                    autoCapitalize="none"
                    disabled={saving}
                    className={inputClass}
                  />
                  <input
                    aria-label="Valore della nuova variabile"
                    type="password"
                    autoComplete="new-password"
                    value={newValue}
                    onChange={(event) => setNewValue(event.target.value)}
                    placeholder="Valore"
                    disabled={saving}
                    className={inputClass}
                  />
                  <Button type="submit" variant="outline" disabled={saving || !key || !newValue.trim() || Boolean(issue)}>
                    Aggiungi
                  </Button>
                  {issue && <p id={issueId} role="status" className="text-xs sm:col-span-full">{issue}</p>}
                </form>
              )}
              {variables.length ? (
                <div className="grid gap-3 md:grid-cols-2">
                  {variables.map((variable) => (
                    <VariableField
                      key={variable.key}
                      variable={variable}
                      readOnly={!data?.update || variable.source === "process"}
                      disabled={saving}
                      value={drafts.get(variable.key) ?? ""}
                      onChange={(value) => setDrafts((current) => new Map(current).set(variable.key, value))}
                    />
                  ))}
                </div>
              ) : (
                <p className="border border-dashed p-6 text-center text-sm text-muted-foreground">
                  {data?.update ? "Aggiungi la prima variabile qui sopra." : "Nessuna variabile visibile."}
                </p>
              )}
              {data?.update && (
                <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-4">
                  <p role="status" className="min-w-0 grow basis-48 text-xs text-muted-foreground">{status}</p>
                  <Button disabled={saving || !pending.length} onClick={() => void save("edit")}>Salva modifiche</Button>
                </div>
              )}
            </CardContent>
          </Card>
          {component.fields?.length ? <ConfigurationEditor component={component} onSaveConfig={onSaveConfig} /> : null}
        </div>
        <div className="min-w-0 space-y-5">
          <Card>
            <CardHeader><CardTitle>Riepilogo</CardTitle></CardHeader>
            <CardContent className="space-y-3 text-sm">
              <Metric label="Sorgenti" value={data?.providerCount ?? 0} />
              {variables.length || data?.update ? (
                <>
                  <Metric label="Variabili visibili" value={variables.length} />
                  <Metric label="Di cui configurate" value={configured} />
                </>
              ) : <Metric label="Variabili configurate" value={data?.configuredCount ?? 0} />}
            </CardContent>
          </Card>
          <InstanceSummary component={component} />
        </div>
      </div>
    </MicrofrontendFrame>
  );
}

function nameIssue(key: string, variables: EnvironmentVariableDto[]): string | undefined {
  if (!key) return undefined;

  if (isReservedKey(key)) return "Questo nome è riservato al sistema.";

  if (!isEnvironmentKey(key)) return "Usa lettere, numeri e trattini bassi. Il nome non può iniziare con un numero.";

  if (variables.some((variable) => variable.key === key)) return "Nome già presente nell’elenco qui sotto.";

  return undefined;
}

interface VariableFieldProps {
  variable: EnvironmentVariableDto;
  value: string;
  readOnly: boolean;
  disabled: boolean;
  onChange(value: string): void;
}

function VariableField({ variable, value, readOnly, disabled, onChange }: VariableFieldProps) {
  return (
    <div className="min-w-0 border bg-muted/15 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <code className="min-w-0 text-xs font-semibold [overflow-wrap:anywhere]">{variable.key}</code>
        <span className="flex flex-wrap gap-1">
          <Badge variant="outline">{sources[variable.source]}</Badge>
          <Badge variant={variable.isSet ? "success" : "outline"}>
            {variable.isSet ? "Configurata" : "Da configurare"}
          </Badge>
        </span>
      </div>
      {!readOnly && (
        <input
          aria-label={"Nuovo valore per " + variable.key}
          type="password"
          autoComplete="new-password"
          value={value}
          placeholder={variable.isSet ? "••••" : "Valore"}
          disabled={disabled}
          onChange={(event) => onChange(event.target.value)}
          className={inputClass + " mt-2"}
        />
      )}
    </div>
  );
}

function Metric({ label, value }: { label: string; value: number }) {
  return (
    <div className="flex justify-between gap-4">
      <span className="text-muted-foreground">{label}</span>
      <span className="font-mono text-xs">{value}</span>
    </div>
  );
}
