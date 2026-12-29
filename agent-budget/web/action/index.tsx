"use client";

import {
  Button,
  CardTitle,
  Empty,
  Input,
  MicrofrontendFrame,
  Notice,
  Segmented,
  Stats,
  cn,
  type MicrofrontendProps,
} from "@plaios/microfrontend";
import { useId, useState, type ReactNode } from "react";
import { isPriceableModel } from "../../src/contracts.js";
import type {
  BudgetDashboard, BudgetData, BudgetSettings, Period, UsageReport,
} from "../../src/index.js";

const pageTitle = "Consumi e costi";
const pageDescription = "Quanto usi i modelli e quanto costa, ai prezzi del fornitore o alle tariffe che imposti qui.";

const periods: readonly { value: Period; label: string }[] = [
  { value: "today", label: "Oggi" },
  { value: "7d", label: "7 giorni" },
  { value: "30d", label: "30 giorni" },
  { value: "month", label: "Mese" },
];

const alerts = new Map([
  ["Monthly token threshold reached", "Soglia mensile di token raggiunta"],
  ["Monthly estimated cost threshold reached", "Soglia di spesa mensile stimata raggiunta"],
]);

const number = new Intl.NumberFormat("it-IT");
const seconds = new Intl.NumberFormat("it-IT", { maximumFractionDigits: 1 });
const date = new Intl.DateTimeFormat("it-IT", { dateStyle: "medium", timeZone: "UTC" });
const shortDate = new Intl.DateTimeFormat("it-IT", { day: "2-digit", month: "2-digit", timeZone: "UTC" });
const dollars = (maximumFractionDigits: number) => new Intl.NumberFormat("it-IT", {
  style: "currency",
  currency: "USD",
  currencyDisplay: "code",
  maximumFractionDigits,
});
const wholeCents = dollars(2);
const smallAmounts = dollars(4);
const tinyAmounts = dollars(12);

function cost(value: number | null) {
  if (value === null) return "Non disponibile";

  if (value > 0 && value < 1e-12) return "< " + tinyAmounts.format(1e-12);

  const format = value >= 1 ? wholeCents : value >= .01 ? smallAmounts : tinyAmounts;

  return format.format(value).replace("\u00a0", " ");
}

function ms(value: number | null) {
  if (value === null) return "—";

  return value < 1_000 ? number.format(value) + " ms" : seconds.format(value / 1_000) + " s";
}

function tokens(value: number, incompleteTurns: number) {
  if (!incompleteTurns) return number.format(value);

  return number.format(value) + (value === 1 ? " noto" : " noti");
}

const noteStyle = "max-w-[65ch] text-sm leading-6 text-muted-foreground";
const fieldStyle = "grid min-w-0 content-start gap-1.5 text-sm font-medium";
const headStyle = "py-2 pl-4 text-right text-sm font-normal text-muted-foreground first:pl-0 first:text-left";
const cellStyle = "py-3 pl-4 text-right align-top text-sm leading-6 whitespace-nowrap";
const rowHeadStyle = "py-3 text-left align-top text-[15px] leading-6 font-medium";

export default function BudgetPage({ component, data }: MicrofrontendProps<BudgetData>) {
  if (data?.configured && data.dashboard) {
    return <Dashboard key={component.instanceId} component={component} data={data} initial={data.dashboard} />;
  }

  return (
    <MicrofrontendFrame component={component} title={pageTitle} description={pageDescription}>
      {data
        ? <Empty title="Manca il proprietario">Imposta AGENT_OS_USER_ID sul server per vedere i tuoi consumi.</Empty>
        : <Notice role="status">Caricamento dei consumi…</Notice>}
    </MicrofrontendFrame>
  );
}

function Dashboard({ component, data, initial }: Pick<MicrofrontendProps, "component"> & {
  data: BudgetData;
  initial: BudgetDashboard;
}) {
  const [result, setResult] = useState<{ from: BudgetDashboard; view: BudgetDashboard }>();
  const view = result?.from === initial ? result.view : initial;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const { settings, report } = view;
  const { totals, month, period, models } = report;

  async function update(operation: () => Promise<BudgetDashboard>, message?: string) {
    if (busy) return;

    setBusy(true);
    setError(undefined);
    setNotice(undefined);

    try {
      setResult({ from: initial, view: await operation() });
      setNotice(message);
    } catch {
      setError(message
        ? "Salvataggio non confermato. Controlla che le soglie siano positive e che ogni modello compaia una volta sola."
        : "Impossibile aggiornare i consumi. Riprova tra poco.");
    } finally {
      setBusy(false);
    }
  }

  function load(period: Period) {
    if (data.queries) void update(() => data.queries!.usage(period));
  }

  return (
    <MicrofrontendFrame
      component={component}
      title={pageTitle}
      description={pageDescription}
      actions={(
        <Button variant="ghost" disabled={!data.queries || busy} onClick={() => load(period)}>
          {busy ? "Aggiornamento…" : "Aggiorna"}
        </Button>
      )}
    >
      <div className="space-y-12 [overflow-wrap:anywhere]" aria-busy={busy}>
        {month.alerts.map((alert) => (
          <Notice key={alert} tone="warning">{alerts.get(alert) ?? "Soglia mensile raggiunta"}</Notice>
        ))}
        {report.atRetentionLimit && (
          <Notice tone="warning">Limite di conservazione raggiunto. I totali potrebbero escludere i consumi più vecchi.</Notice>
        )}
        {error && <Notice tone="error">{error}</Notice>}

        <section className="space-y-6">
          <Segmented label="Periodo dei consumi" value={period} options={periods} onChange={load} />
          <div>
            <h2 className="text-sm leading-6 text-muted-foreground">
              {totals.unpricedTurns && totals.estimatedCostUsd !== null ? "Costo stimato parziale" : "Costo stimato"}
              {", "}
              {report.from !== report.through.slice(0, 10) && date.format(new Date(report.from)) + " – "}
              {date.format(new Date(report.through))} UTC
            </h2>
            <p className="text-3xl leading-10 font-semibold tracking-[-0.03em]">
              {totals.turns ? cost(totals.estimatedCostUsd) : "—"}
            </p>
            {totals.unpricedTurns > 0 && (
              <p className={noteStyle}>
                {totals.unpricedTurns === 1 ? "Per un turno" : `Per ${number.format(totals.unpricedTurns)} turni`}
                {" "}manca il prezzo di almeno un modello, oppure i conteggi sono incompleti.
              </p>
            )}
          </div>
          {totals.turns > 0 && (
            <Stats items={[
              { label: "Turni", value: number.format(totals.turns) },
              { label: "Token in ingresso", value: tokens(totals.inputTokens, totals.incompleteTurns) },
              { label: "Token in uscita", value: tokens(totals.outputTokens, totals.incompleteTurns) },
              ...(totals.estimatedTurns ? [{ label: "Turni con token stimati", value: number.format(totals.estimatedTurns) }] : []),
              ...(totals.incompleteTurns ? [{ label: "Turni incompleti", value: number.format(totals.incompleteTurns) }] : []),
            ]} />
          )}
        </section>

        <div className="grid items-start gap-x-16 gap-y-12 lg:grid-cols-[minmax(0,1fr)_minmax(16rem,20rem)]">
          <History report={report} />
          <section className="space-y-5">
            <CardTitle>Soglie mensili</CardTitle>
            <Meter label={month.incompleteTurns ? "Token noti" : "Token"} value={month.tokens} limit={month.tokenLimit} />
            <Meter
              label={month.unpricedTurns && month.estimatedCostUsd !== null ? "Costo stimato parziale" : "Costo stimato"}
              value={month.estimatedCostUsd}
              limit={month.costLimitUsd}
              usd
            />
            <p className={noteStyle}>Sono avvisi: le richieste continuano anche oltre la soglia. Il mese segue l’ora UTC.</p>
          </section>
        </div>

        <Models report={report} />

        <div>
          <details>
            <summary className="w-fit rounded-md text-[17px] leading-6 font-semibold tracking-[-0.015em]">Soglie e tariffe</summary>
            <SettingsForm
              key={JSON.stringify(settings)}
              settings={settings}
              models={models.map((row) => row.model).filter(isPriceableModel)}
              disabled={busy || !data.actions}
              save={(next) => void update(() => data.actions!.save(next, period), "Impostazioni salvate.")}
            />
          </details>
          {notice && <Notice role="status" className="mt-3">{notice}</Notice>}
        </div>

        <Performance report={report} />
      </div>
    </MicrofrontendFrame>
  );
}

function History({ report }: { report: UsageReport }) {
  const { history } = report;
  const peak = Math.max(1, ...history.map((day) => day.inputTokens + day.outputTokens));

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
        <CardTitle>Cronologia</CardTitle>
        {history.length > 0 && (
          <p className="flex flex-wrap gap-x-5 text-sm text-muted-foreground" aria-hidden="true">
            <span className="flex items-center gap-2"><i className="size-2.5 rounded-full bg-primary" />Ingresso</span>
            <span className="flex items-center gap-2"><i className="size-2.5 rounded-full bg-primary/35" />Uscita</span>
          </p>
        )}
      </div>
      {!history.length ? (
        <Empty title="Nessun turno registrato nel periodo" className="py-2">Avvia una conversazione per vedere i consumi.</Empty>
      ) : (
        <ol className="space-y-3">
          {history.map(({ day, inputTokens, outputTokens, estimatedCostUsd }) => (
            <li
              key={day}
              className="grid grid-cols-[2.75rem_minmax(0,1fr)_auto] items-center gap-x-4 text-sm sm:grid-cols-[2.75rem_minmax(0,1fr)_4.5rem_8rem]"
            >
              <time className="text-muted-foreground" dateTime={day}>{shortDate.format(new Date(day))}</time>
              <div className="flex h-2.5 gap-0.5" aria-hidden="true">
                <i className="min-w-0.5 rounded-full bg-primary" style={{ width: (100 * inputTokens / peak) + "%" }} />
                <i className="min-w-0.5 rounded-full bg-primary/35" style={{ width: (100 * outputTokens / peak) + "%" }} />
              </div>
              <span className="text-right">
                <span className="sr-only">In ingresso {number.format(inputTokens)}, in uscita {number.format(outputTokens)}, totale </span>
                {number.format(inputTokens + outputTokens)}
              </span>
              <span className="col-start-3 text-right text-muted-foreground sm:col-start-auto">{cost(estimatedCostUsd)}</span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

function Models({ report: { models } }: { report: UsageReport }) {
  return (
    <section className="space-y-2">
      <CardTitle>Modelli</CardTitle>
      {!models.length ? <p className="text-[15px] text-muted-foreground">Nessun modello registrato nel periodo.</p> : (
        <div className="budget-table">
          <table className="w-full" aria-label="Consumi per modello">
            <thead>
              <tr className="border-b">
                <th className={headStyle}>Modello</th>
                <th className={headStyle}>Chiamate</th>
                <th className={headStyle}>Ingresso</th>
                <th className={headStyle}>Uscita</th>
                <th className={headStyle}>Stima</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {models.map((row) => (
                <tr key={row.model}>
                  <th scope="row" className={rowHeadStyle}>
                    {isPriceableModel(row.model) ? row.model : "Modello non identificato"}
                    {row.modelTier && <span className="font-normal text-muted-foreground"> · {row.modelTier}</span>}
                    {row.incompleteTurns > 0 && (
                      <span className="block text-sm font-normal text-muted-foreground">
                        Conteggi incompleti in {row.incompleteTurns === 1 ? "un turno" : number.format(row.incompleteTurns) + " turni"}
                      </span>
                    )}
                  </th>
                  <td className={cellStyle} data-label="Chiamate">{number.format(row.modelCalls)}</td>
                  <td className={cellStyle} data-label="Ingresso">{tokens(row.inputTokens, row.incompleteTurns)}</td>
                  <td className={cellStyle} data-label="Uscita">{tokens(row.outputTokens, row.incompleteTurns)}</td>
                  <td className={cellStyle} data-label="Stima">
                    {cost(row.estimatedCostUsd)}
                    {row.unpricedTurns > 0 && (
                      <span className="block text-muted-foreground">
                        {row.unpricedTurns === 1 ? "un turno senza prezzo" : number.format(row.unpricedTurns) + " turni senza prezzo"}
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {models.length > 1 && (
        <p className={noteStyle}>
          Un turno può usare più modelli: qui trovi la stima di ciascuno, anche quando il costo del turno è incompleto.
        </p>
      )}
    </section>
  );
}

function Performance({ report: { channels, latency, plugins, totals } }: { report: UsageReport }) {
  return (
    <details>
      <summary className="w-fit rounded-md text-[17px] leading-6 font-semibold tracking-[-0.015em]">Prestazioni</summary>
      <div className="space-y-8 pt-5">
        <Stats items={[
          { label: "Durata media", value: ms(latency.durationMs) },
          { label: "Primo token", value: ms(latency.firstTokenMs) },
          { label: "Contesto", value: ms(latency.contextMs) },
          { label: "Instradamento", value: ms(latency.routeMs) },
          { label: "Turni falliti", value: number.format(totals.failedTurns) },
          { label: "Chiamate ai modelli", value: number.format(totals.modelCalls) },
          { label: "Chiamate agli strumenti", value: number.format(totals.toolCalls) },
        ]} />
        {channels.length > 0 && (
          <p className={noteStyle}>
            Turni per canale: {channels.map(({ channel, turns }) => channel + " " + number.format(turns)).join(", ")}.
          </p>
        )}
        {plugins.length > 0 && (
          <div>
            <div className="budget-table">
              <table className="w-full" aria-label="Prestazioni dei plugin">
                <thead>
                  <tr className="border-b">
                    <th className={headStyle}>Funzione</th>
                    <th className={headStyle}>Chiamate</th>
                    <th className={headStyle}>Errori</th>
                    <th className={headStyle}>Media</th>
                    <th className={headStyle}>p95</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {plugins.map((row) => (
                    <tr key={row.capabilityId}>
                      <th scope="row" className={cn(rowHeadStyle, "font-mono text-[13px] font-normal")}>{row.capabilityId}</th>
                      <td className={cellStyle} data-label="Chiamate">{number.format(row.calls)}</td>
                      <td className={cn(cellStyle, row.failures > 0 && "text-destructive")} data-label="Errori">
                        {number.format(row.failures)}
                      </td>
                      <td className={cellStyle} data-label="Media">{ms(row.averageMs)}</td>
                      <td className={cellStyle} data-label="p95">{ms(row.p95Ms)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className={cn(noteStyle, "mt-2")}>Il 95% delle chiamate finisce entro il tempo della colonna p95.</p>
          </div>
        )}
      </div>
    </details>
  );
}

function Meter({ label, value, limit, usd }: {
  label: string;
  value: number | null;
  limit: number | null;
  usd?: boolean;
}) {
  const format = (amount: number) => usd ? cost(amount) : number.format(amount);
  const tracked = limit !== null && value !== null;

  return (
    <div className="space-y-2">
      <p className="flex flex-wrap items-baseline justify-between gap-x-4 text-[15px] leading-6">
        <span>{label}</span>
        <span>
          <strong className="font-semibold">{value === null ? "Non disponibile" : format(value)}</strong>
          <span className="text-sm text-muted-foreground">{limit === null ? ", nessuna soglia" : " su " + format(limit)}</span>
        </span>
      </p>
      {tracked && (
        <progress
          className="budget-meter"
          data-over={value >= limit}
          aria-label={label}
          max={limit}
          value={Math.min(value, limit)}
        />
      )}
    </div>
  );
}

function RateField({ label, value, onChange }: { label: string; value: string; onChange(value: string): void }) {
  return (
    <label className={fieldStyle}>{label}
      <Input
        required type="number" min="0" max="1000000" step="0.000001"
        value={value} onChange={(event) => onChange(event.target.value)}
      />
    </label>
  );
}

function SettingsForm({ settings, models, disabled, save }: {
  settings: BudgetSettings;
  models: string[];
  disabled: boolean;
  save(settings: BudgetSettings): void;
}) {
  const listId = useId();
  const [rates, setRates] = useState(() => settings.rates.map((rate) => ({
    model: rate.model,
    input: String(rate.inputPerMillion),
    output: String(rate.outputPerMillion),
  })));

  return (
    <form className="max-w-3xl pt-5" onSubmit={(event) => {
      event.preventDefault();
      const fields = new FormData(event.currentTarget);
      const threshold = (key: string) => fields.get(key) ? Number(fields.get(key)) : null;
      save({
        monthlyTokens: threshold("tokens"),
        monthlyUsd: threshold("usd"),
        rates: rates.map((rate) => ({
          model: rate.model.trim(),
          inputPerMillion: Number(rate.input),
          outputPerMillion: Number(rate.output),
        })),
      });
    }}>
      <fieldset disabled={disabled} className="min-w-0 space-y-8">
        <Group title="Avvisami oltre questa soglia al mese" note="Un campo vuoto non manda avvisi.">
          <div className="grid gap-4 sm:grid-cols-2">
            <label className={fieldStyle}>Token<Input type="number" min="1" name="tokens" defaultValue={settings.monthlyTokens ?? ""} placeholder="Nessuna soglia" /></label>
            <label className={fieldStyle}>Costo in USD<Input type="number" min="0" step="any" name="usd" defaultValue={settings.monthlyUsd ?? ""} placeholder="Nessuna soglia" /></label>
          </div>
        </Group>
        <Group
          title="Tariffe dei modelli"
          note="USD per milione di token, zero per i modelli gratuiti. Ogni modifica ricalcola tutta la cronologia."
        >
          <datalist id={listId}>{models.map((model) => <option key={model} value={model} />)}</datalist>
          <div className="divide-y">
            {rates.map((rate, index) => {
              function set(field: keyof typeof rate, value: string) {
                setRates(rates.map((row, i) => i === index ? { ...row, [field]: value } : row));
              }

              return (
                <div key={index} className="grid grid-cols-2 items-end gap-4 py-4 first:pt-0 sm:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)_minmax(0,1fr)_auto]">
                  <label className={cn(fieldStyle, "col-span-2 sm:col-span-1")}>Modello
                    <Input required maxLength={160} list={listId} value={rate.model} onChange={(event) => set("model", event.target.value)} />
                  </label>
                  <RateField label="Ingresso" value={rate.input} onChange={(value) => set("input", value)} />
                  <RateField label="Uscita" value={rate.output} onChange={(value) => set("output", value)} />
                  <Button
                    variant="ghost"
                    size="lg"
                    className="justify-self-start px-3"
                    aria-label={"Rimuovi tariffa " + (rate.model || index + 1)}
                    onClick={() => setRates(rates.filter((_, i) => i !== index))}
                  >
                    Rimuovi
                  </Button>
                </div>
              );
            })}
          </div>
          <Button
            variant="outline"
            size="sm"
            disabled={disabled || rates.length >= 64}
            onClick={() => setRates([...rates, { model: "", input: "", output: "" }])}
          >
            Aggiungi tariffa
          </Button>
        </Group>
        <Button type="submit">Salva impostazioni</Button>
      </fieldset>
    </form>
  );
}

function Group({ title, note, children }: { title: string; note: string; children: ReactNode }) {
  return (
    <div className="space-y-4">
      <div>
        <h3 className="text-[15px] leading-6 font-semibold">{title}</h3>
        <p className={noteStyle}>{note}</p>
      </div>
      {children}
    </div>
  );
}
