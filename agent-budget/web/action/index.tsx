"use client";

import { Button, Input, MicrofrontendFrame, type MicrofrontendProps } from "@plaios/microfrontend";
import { useId, useState } from "react";
import { isPriceableModel } from "../../src/contracts.js";
import type {
  BudgetDashboard, BudgetData, BudgetSettings, Period, UsageReport,
} from "../../src/index.js";

const labels = {
  today: "Oggi",
  "7d": "7 giorni",
  "30d": "30 giorni",
  month: "Questo mese",
} as const;

const alerts = new Map([
  ["Monthly token threshold reached", "Soglia mensile di token raggiunta"],
  ["Monthly estimated cost threshold reached", "Soglia di spesa mensile stimata raggiunta"],
]);

const number = new Intl.NumberFormat("it-IT");
const date = new Intl.DateTimeFormat("it-IT", { dateStyle: "medium", timeZone: "UTC" });
const shortDate = new Intl.DateTimeFormat("it-IT", { day: "2-digit", month: "2-digit", timeZone: "UTC" });
const dollars = new Intl.NumberFormat("it-IT", {
  style: "currency",
  currency: "USD",
  currencyDisplay: "code",
  maximumFractionDigits: 12,
});

function cost(value: number | null) {
  if (value === null) return "Non disponibile";

  if (value > 0 && value < 1e-12) return "< " + dollars.format(1e-12);

  return dollars.format(value).replace("\u00a0", " ");
}

function ms(value: number | null) {
  return value === null ? "—" : number.format(value) + " ms";
}

function tokens(value: number, incompleteTurns: number) {
  if (!incompleteTurns) return number.format(value);

  return number.format(value) + (value === 1 ? " noto" : " noti");
}

export default function BudgetPage({ component, data }: MicrofrontendProps<BudgetData>) {
  return (
    <MicrofrontendFrame
      component={component}
      title="Consumi e costi"
      description="Controlla i consumi e le prestazioni dei plugin. La stima dei costi usa le tariffe che imposti qui."
    >
      {!data ? <p role="status">Caricamento dei consumi…</p> : !data.configured || !data.dashboard ? (
        <p>Imposta AGENT_OS_USER_ID sul server per vedere i tuoi consumi.</p>
      ) : (
        <Dashboard key={component.instanceId} data={data} initial={data.dashboard} />
      )}
    </MicrofrontendFrame>
  );
}

function Dashboard({ data, initial }: { data: BudgetData; initial: BudgetDashboard }) {
  const [result, setResult] = useState<{ from: BudgetDashboard; view: BudgetDashboard }>();
  const view = result?.from === initial ? result.view : initial;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const { settings, report } = view;
  const { totals, month, latency, period, models, plugins } = report;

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
    <div className="agent-budget" aria-busy={busy}>
      <div className="budget-tools">
        <div role="group" aria-label="Periodo dei consumi">
          {Object.entries(labels).map(([key, label]) => (
            <Button
              key={key}
              size="sm"
              variant={period === key ? "secondary" : "ghost"}
              aria-pressed={period === key}
              disabled={!data.queries || busy}
              onClick={() => load(key as Period)}
            >
              {label}
            </Button>
          ))}
        </div>
        <Button size="sm" variant="outline" disabled={!data.queries || busy} onClick={() => load(period)}>
          {busy ? "Aggiornamento…" : "Aggiorna"}
        </Button>
      </div>
      {report.atRetentionLimit && (
        <p className="budget-warning">Limite di conservazione raggiunto. I totali potrebbero escludere i consumi più vecchi.</p>
      )}
      <div className="budget-layout">
        <div className="budget-readout">
          <section>
            <div className="budget-total">
              <h2>{totals.unpricedTurns && totals.estimatedCostUsd !== null ? "Costo stimato parziale" : "Costo stimato"}</h2>
              <strong>{totals.turns ? cost(totals.estimatedCostUsd) : "—"}</strong>
              <span>
                {report.from !== report.through.slice(0, 10) && date.format(new Date(report.from)) + " – "}
                {date.format(new Date(report.through))} UTC
              </span>
            </div>
            {totals.turns > 0 && (
              <p>
                Turni totali {number.format(totals.turns)} · Con token stimati {number.format(totals.estimatedTurns)}
                {" · "}Con conteggi incompleti {number.format(totals.incompleteTurns)}
                {" · "}Esclusi dal costo {number.format(totals.unpricedTurns)}
              </p>
            )}
            {totals.unpricedTurns > 0 && (
              <p>La stima esclude l’intero turno se i conteggi sono incompleti o se per un modello non è impostata nessuna tariffa.</p>
            )}
            <History report={report} />
          </section>

          <section>
            <h2>Modelli</h2>
            {models.length > 1 && (
              <p>
                Un turno può usare più modelli. Se il costo del turno è incompleto, qui trovi comunque le stime
                disponibili per ciascun modello.
              </p>
            )}
            {!models.length ? <p>Nessun modello registrato nel periodo selezionato.</p> : (
              <div className="budget-table" role="region" aria-label="Consumi per modello" tabIndex={0}>
                <table>
                  <thead><tr><th>Modello e livello</th><th>Chiamate</th><th>Ingresso</th><th>Uscita</th><th>Stima</th></tr></thead>
                  <tbody>
                    {models.map((row) => (
                      <tr key={row.model}>
                        <th scope="row">
                          {isPriceableModel(row.model) ? row.model : "Modello non identificato"}
                          <small>{row.modelTier ?? "Livello non disponibile"}</small>
                          {row.incompleteTurns > 0 && (
                            <small>Conteggi incompleti in {row.incompleteTurns === 1 ? "un turno" : number.format(row.incompleteTurns) + " turni"}</small>
                          )}
                        </th>
                        <td data-label="Chiamate">{number.format(row.modelCalls)}</td>
                        <td data-label="Ingresso">{tokens(row.inputTokens, row.incompleteTurns)}</td>
                        <td data-label="Uscita">{tokens(row.outputTokens, row.incompleteTurns)}</td>
                        <td data-label="Stima">
                          {cost(row.estimatedCostUsd)}
                          {row.unpricedTurns > 0 && <small>Turni esclusi {number.format(row.unpricedTurns)}</small>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section>
            <h2>Prestazioni per turno</h2>
            <p>
              Turni falliti {number.format(totals.failedTurns)} · Chiamate ai modelli {number.format(totals.modelCalls)}
              {" · "}Chiamate agli strumenti {number.format(totals.toolCalls)}
            </p>
            <dl className="budget-times">
              <div><dt>Durata media</dt><dd>{ms(latency.durationMs)}</dd></div>
              <div><dt>Primo token</dt><dd>{ms(latency.firstTokenMs)}</dd></div>
              <div><dt>Contesto</dt><dd>{ms(latency.contextMs)}</dd></div>
              <div><dt>Instradamento</dt><dd>{ms(latency.routeMs)}</dd></div>
            </dl>
            <p>{report.channels.map(({ channel, turns }) => channel + " (" + number.format(turns) + ")").join(", ")}</p>
          </section>

          <section>
            <h2>Prestazioni dei plugin</h2>
            {plugins.length > 0 && <p>Il 95% delle chiamate si conclude entro il tempo indicato nella colonna p95.</p>}
            {!plugins.length ? <p>Nessuna chiamata ai plugin nel periodo selezionato.</p> : (
              <div className="budget-table" role="region" aria-label="Prestazioni dei plugin" tabIndex={0}>
                <table>
                  <thead><tr><th>Funzione</th><th>Chiamate</th><th>Errori</th><th>Media</th><th>p95</th></tr></thead>
                  <tbody>
                    {plugins.map((row) => (
                      <tr key={row.capabilityId}>
                        <th scope="row">{row.capabilityId}</th>
                        <td data-label="Chiamate">{number.format(row.calls)}</td>
                        <td data-label="Errori" className={row.failures ? "budget-warning" : ""}>
                          {number.format(row.failures)}
                        </td>
                        <td data-label="Media">{ms(row.averageMs)}</td>
                        <td data-label="p95">{ms(row.p95Ms)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
        <aside>
          <section>
            <h2>Soglie mensili</h2>
            <p>Mese in corso (UTC). Le richieste continuano anche se superi le soglie.</p>
            <Meter label={month.incompleteTurns ? "Token noti" : "Token"} value={month.tokens} limit={month.tokenLimit} />
            <Meter
              label={month.unpricedTurns && month.estimatedCostUsd !== null ? "Costo stimato parziale" : "Costo stimato"}
              value={month.estimatedCostUsd}
              limit={month.costLimitUsd}
              usd
            />
            {(month.estimatedTurns > 0 || month.incompleteTurns > 0 || month.unpricedTurns > 0) && (
              <p>
                Turni con token stimati {number.format(month.estimatedTurns)} · Con conteggi incompleti{" "}
                {number.format(month.incompleteTurns)} · Esclusi dal costo {number.format(month.unpricedTurns)}
              </p>
            )}
            {month.alerts.map((alert) => (
              <p key={alert} className="budget-warning">{alerts.get(alert) ?? "Soglia mensile raggiunta"}</p>
            ))}
          </section>
          <SettingsForm
            key={JSON.stringify(settings)}
            settings={settings}
            models={models.map((row) => row.model).filter(isPriceableModel)}
            disabled={busy || !data.actions}
            save={(next) => void update(() => data.actions!.save(next, period), "Impostazioni salvate.")}
          />
          {notice && <p role="status">{notice}</p>}
          {error && <p role="alert" className="budget-warning">{error}</p>}
        </aside>
      </div>
    </div>
  );
}

function History({ report }: { report: UsageReport }) {
  const { history, totals } = report;
  const peak = Math.max(1, ...history.map((day) => day.inputTokens + day.outputTokens));

  return (
    <div className="budget-history">
      <h2>Cronologia</h2>
      {!history.length ? <p>Nessun turno registrato nel periodo. Avvia una conversazione per vedere i consumi.</p> : (
        <>
          <div className="budget-legend">
            <span>{totals.incompleteTurns ? "Token noti in ingresso" : "In ingresso"} {number.format(totals.inputTokens)}</span>
            <span>{totals.incompleteTurns ? "Token noti in uscita" : "In uscita"} {number.format(totals.outputTokens)}</span>
          </div>
          <ol>
            {history.map(({ day, inputTokens, outputTokens, estimatedCostUsd }) => (
              <li key={day}>
                <time dateTime={day}>{shortDate.format(new Date(day))}</time>
                <div className="budget-bar" aria-hidden="true">
                  <i style={{ width: (100 * inputTokens / peak) + "%" }} />
                  <i style={{ width: (100 * outputTokens / peak) + "%" }} />
                </div>
                <span>
                  <span className="sr-only">In ingresso {number.format(inputTokens)}, in uscita {number.format(outputTokens)}, totale </span>
                  {number.format(inputTokens + outputTokens)}
                </span>
                <span>{cost(estimatedCostUsd)}</span>
              </li>
            ))}
          </ol>
        </>
      )}
    </div>
  );
}

function Meter({ label, value, limit, usd }: {
  label: string;
  value: number | null;
  limit: number | null;
  usd?: boolean;
}) {
  const format = (amount: number) => usd ? cost(amount) : number.format(amount);

  return (
    <div className="budget-meter">
      <div>
        <span>{label}</span>
        <b>{value === null ? "Non disponibile" : format(value)}</b>
      </div>
      <small>{limit === null ? "Nessuna soglia" : "Soglia mensile " + format(limit)}</small>
      {limit !== null && value !== null && (
        <progress aria-label={label} max={limit} value={Math.min(value, limit)} />
      )}
    </div>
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
    <form onSubmit={(event) => {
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
      <fieldset disabled={disabled}>
        <legend>Imposta gli avvisi</legend>
        <p>Inserisci soglie positive. Lascia vuoto un campo per disattivare l’avviso.</p>
        <div className="budget-pair">
          <label>Token<Input type="number" min="1" name="tokens" defaultValue={settings.monthlyTokens ?? ""} placeholder="Disattivato" /></label>
          <label>USD<Input type="number" min="0" step="any" name="usd" defaultValue={settings.monthlyUsd ?? ""} placeholder="Disattivato" /></label>
        </div>
        <h2>Tariffe dei modelli</h2>
        <p>
          Tariffe in USD per milione di token, fino a sei decimali. Ogni modifica ricalcola l’intera cronologia.
          Usa zero per i modelli gratuiti.
        </p>
        <datalist id={listId}>{models.map((model) => <option key={model} value={model} />)}</datalist>
        {rates.map((rate, index) => {
          function set(field: keyof typeof rate, value: string) {
            setRates(rates.map((row, i) => i === index ? { ...row, [field]: value } : row));
          }

          return (
            <div key={index} className="budget-rate">
              <label>ID modello
                <Input required maxLength={160} list={listId} value={rate.model} onChange={(e) => set("model", e.target.value)} />
              </label>
              <div className="budget-pair">
                <label>Ingresso
                  <Input
                    required type="number" min="0" max="1000000" step="0.000001"
                    value={rate.input} onChange={(e) => set("input", e.target.value)}
                  />
                </label>
                <label>Uscita
                  <Input
                    required type="number" min="0" max="1000000" step="0.000001"
                    value={rate.output} onChange={(e) => set("output", e.target.value)}
                  />
                </label>
              </div>
              <Button
                variant="ghost"
                size="sm"
                aria-label={"Rimuovi tariffa " + (rate.model || index + 1)}
                onClick={() => setRates(rates.filter((_, i) => i !== index))}
              >
                Rimuovi tariffa
              </Button>
            </div>
          );
        })}
        <Button
          variant="outline"
          disabled={disabled || rates.length >= 64}
          onClick={() => setRates([...rates, { model: "", input: "", output: "" }])}
        >
          Aggiungi tariffa
        </Button>
        <Button type="submit">Salva impostazioni</Button>
      </fieldset>
    </form>
  );
}
