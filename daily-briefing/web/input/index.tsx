"use client";

import {
  Button,
  CardTitle,
  Empty,
  Input,
  MicrofrontendFrame,
  Notice,
  Switch,
  type MicrofrontendProps,
} from "@plaios/microfrontend";
import { useState, type ReactNode } from "react";
import type { BriefingData, BriefingSettings, BriefingSnapshot } from "../../src/index.js";

const results = {
  unchanged: "Nessuna novità",
  pending: "Consegna non confermata",
  sent: "Inoltrato al canale di destinazione",
  failed: "Invio non riuscito o non confermato",
  saved: "Salvato in privato",
};
const pageDescription = "Le priorità delle fonti che scegli. «Genera ora» aggiorna il riepilogo senza inviare notifiche.";

const shortTime = new Intl.DateTimeFormat("it-IT", {
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
});
const calendarDate = new Intl.DateTimeFormat("it-IT", { dateStyle: "long", timeZone: "UTC" });
const errors = new Map([
  ["Main summaries are unavailable. Refresh to try again.", "Fonti di Main non disponibili. Ricarica la pagina per riprovare."],
  ["Scheduled check failed. The next check will retry.", "Controllo automatico non riuscito. Il sistema riproverà al prossimo controllo."],
  ["Enter a time between 00:00 and 23:59.", "Inserisci un orario tra le 00:00 e le 23:59."],
  ["Enter a valid IANA time zone such as Europe/Rome.", "Inserisci un fuso orario valido, ad esempio Europe/Rome."],
  ["Use a channel name or leave notifications off.", "Indica un canale valido o disattiva le notifiche."],
  ["Select up to 64 distinct sources.", "Seleziona al massimo 64 fonti diverse."],
]);

function errorMessage(message: string) {
  return errors.get(message) ?? "Impossibile aggiornare il riepilogo. Riprova tra poco.";
}

/** Sources write their times as ISO text, so show them as the reader's local time. */
function readable(detail: string) {
  return detail.replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, (iso) => shortTime.format(new Date(iso)));
}

export default function BriefingPage({ component, data }: MicrofrontendProps<BriefingData>) {
  if (data?.configured && data.snapshot) {
    return <Reader key={component.instanceId} component={component} data={data} initial={data.snapshot} />;
  }

  return (
    <MicrofrontendFrame component={component} title="Riepilogo giornaliero" description={pageDescription}>
      {data
        ? <Empty title="Manca il proprietario">Imposta AGENT_OS_USER_ID sul server per attivare il tuo riepilogo privato.</Empty>
        : <Notice role="status">Caricamento del riepilogo…</Notice>}
    </MicrofrontendFrame>
  );
}

type Operation = "generate" | "save" | "refresh";

function Reader({ component, data, initial }: Pick<MicrofrontendProps, "component"> & {
  data: BriefingData;
  initial: BriefingSnapshot;
}) {
  const [result, setResult] = useState<{ from: BriefingSnapshot; value: BriefingSnapshot }>();
  const snapshot = result?.from === initial ? result.value : initial;
  const [busy, setBusy] = useState<Operation>();
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const { latest, settings, lastCheck } = snapshot;
  const { actions, sources } = data;
  const disabled = Boolean(busy || !actions);

  async function update(action: Operation, apply: () => Promise<BriefingSnapshot>) {
    if (disabled) return;

    setBusy(action);
    setError(undefined);
    setNotice(undefined);

    try {
      setResult({ from: initial, value: await apply() });

      if (action === "save") setNotice("Impostazioni salvate.");
    } catch (error) {
      setError(errorMessage(error instanceof Error ? error.message : ""));
    } finally {
      setBusy(undefined);
    }
  }

  return (
    <MicrofrontendFrame
      component={component}
      title="Riepilogo giornaliero"
      description={pageDescription}
      actions={(
        <>
          <Button
            variant="ghost"
            disabled={disabled}
            onClick={() => actions && void update("refresh", actions.refresh)}
          >
            {busy === "refresh" ? "Aggiornamento…" : "Aggiorna"}
          </Button>
          <Button
            disabled={disabled}
            onClick={() => actions && void update("generate", actions.generate)}
          >
            {busy === "generate" ? "Generazione…" : "Genera ora"}
          </Button>
        </>
      )}
    >
      {data.error && <Notice tone="error">{errorMessage(data.error)}</Notice>}
      {error && <Notice tone="error">{error}</Notice>}
      <div
        className="grid items-start gap-x-16 gap-y-12 [overflow-wrap:anywhere] lg:grid-cols-[minmax(0,1fr)_minmax(18rem,22rem)]"
        aria-busy={Boolean(busy)}
      >
        <section aria-label="Ultimo riepilogo" aria-live="polite">
          {latest && (
            <CardTitle>
              <time dateTime={latest.generatedAt}>
                {new Intl.DateTimeFormat("it-IT", {
                  timeZone: settings.timezone,
                  dateStyle: "long",
                  timeStyle: "short",
                }).format(new Date(latest.generatedAt))}
              </time>
            </CardTitle>
          )}
          {latest?.highlights.length ? (
            <ol className="divide-y">
              {latest.highlights.map(({ instanceId, title, status, details }) => (
                <li key={instanceId} className="py-5">
                  <h3 className="flex flex-wrap items-baseline justify-between gap-x-6 text-[15px] leading-6 font-semibold">
                    {title}
                    {status === "attention" && <span className="text-sm font-medium text-warning">Da verificare</span>}
                    {status === "busy" && <span className="text-sm font-medium text-primary">In corso</span>}
                  </h3>
                  <ul className="mt-1 max-w-[65ch] space-y-1 text-[15px] leading-6 text-muted-foreground">
                    {details.map((detail) => <li key={detail}>{readable(detail)}</li>)}
                  </ul>
                </li>
              ))}
            </ol>
          ) : (
            <Empty title={latest ? "Nessuna novità" : "Il tuo primo riepilogo"} className="pt-3">
              {settings.sources?.length === 0
                ? "Seleziona almeno una fonte e salva le impostazioni per includerne gli aggiornamenti."
                : latest ? "Le fonti selezionate non segnalano aggiornamenti."
                  : "Scegli le fonti, poi «Genera ora». Puoi farlo anche senza programmarlo ogni giorno."}
            </Empty>
          )}
        </section>
        <section className="space-y-5">
          <div className="space-y-1">
            <CardTitle>Ogni giorno</CardTitle>
            {settings.enabled && !data.listening && (
              <Notice tone="warning" className="text-sm">Controlli sospesi. Riprenderanno quando il servizio sarà di nuovo attivo.</Notice>
            )}
            {lastCheck && (
              <Notice tone={lastCheck.result === "failed" ? "error" : "info"} role={undefined} className="text-sm">
                Ultimo controllo del{" "}
                <time dateTime={lastCheck.date}>{calendarDate.format(new Date(lastCheck.date))}</time>.
                {" "}{results[lastCheck.result]}.
              </Notice>
            )}
          </div>
          <Preferences
            key={JSON.stringify(settings)}
            settings={settings}
            sources={sources}
            disabled={disabled}
            saving={busy === "save"}
            save={(next) => actions && void update("save", () => actions.save(next))}
          />
          {notice && <Notice role="status">{notice}</Notice>}
        </section>
      </div>
    </MicrofrontendFrame>
  );
}

function Toggle({ checked, onChange, children }: {
  checked: boolean;
  onChange(checked: boolean): void;
  children: ReactNode;
}) {
  return (
    <label className="flex items-center justify-between gap-6 text-[15px] leading-6">
      {children}
      <Switch checked={checked} onChange={onChange} />
    </label>
  );
}

const fieldStyle = "grid min-w-0 content-start gap-1.5 text-sm font-medium";
const checkStyle = "flex min-h-9 items-center gap-3 text-[15px]";
const boxStyle = "size-4 shrink-0 accent-primary";

function Preferences({ settings, sources, disabled, saving, save }: {
  settings: BriefingSettings;
  sources: BriefingData["sources"];
  disabled: boolean;
  saving: boolean;
  save(settings: BriefingSettings): void;
}) {
  const [enabled, setEnabled] = useState(settings.enabled);
  const [notify, setNotify] = useState(Boolean(settings.preferredOutputChannel));
  const [selected, setSelected] = useState(settings.sources);
  const available = sources.map(({ instanceId }) => instanceId);
  const missing = (selected ?? []).filter((id) => !available.includes(id));

  function toggle(id: string) {
    const current = selected ?? available;

    setSelected(current.includes(id) ? current.filter((value) => value !== id) : [...current, id]);
  }

  return (
    <form onSubmit={(event) => {
      event.preventDefault();
      const fields = new FormData(event.currentTarget);
      const channel = String(fields.get("channel") ?? "").trim();
      save({
        enabled,
        time: String(fields.get("time")),
        timezone: String(fields.get("timezone")).trim(),
        preferredOutputChannel: notify && channel ? channel : null,
        sources: selected,
      });
    }}>
      <fieldset disabled={disabled} className="min-w-0 space-y-5">
        <Toggle checked={enabled} onChange={setEnabled}>Genera il riepilogo ogni giorno</Toggle>
        <div className="grid grid-cols-2 gap-4">
          <label className={fieldStyle}>Ora<Input required type="time" name="time" defaultValue={settings.time} /></label>
          <label className={fieldStyle}>Fuso orario
            <Input required name="timezone" maxLength={80} defaultValue={settings.timezone} placeholder="Europe/Rome" />
          </label>
        </div>
        <Toggle checked={notify} onChange={setNotify}>Avvisami quando cambia</Toggle>
        {notify && (
          <label className={fieldStyle}>Canale
            <Input
              name="channel"
              required
              maxLength={64}
              pattern="[a-zA-Z0-9_][a-zA-Z0-9_.\-]*"
              defaultValue={settings.preferredOutputChannel ?? ""}
            />
            <span className="leading-6 font-normal text-muted-foreground">
              Usa un canale che leggi solo tu. Gli avvisi partono solo con il riepilogo giornaliero attivo.
            </span>
          </label>
        )}
        <Toggle checked={selected === null} onChange={(all) => setSelected(all ? null : available)}>
          Includi tutte le fonti, anche le nuove
        </Toggle>
        <div hidden={selected === null} role="group" aria-label="Fonti">
          {sources.map(({ instanceId, title }) => (
            <label key={instanceId} className={checkStyle} title={instanceId}>
              <input
                type="checkbox"
                className={boxStyle}
                checked={selected === null || selected.includes(instanceId)}
                onChange={() => toggle(instanceId)}
              />
              {title}
            </label>
          ))}
          {missing.map((id) => (
            <label key={id} className={checkStyle}>
              <input type="checkbox" className={boxStyle} checked onChange={() => toggle(id)} />
              <span>{id} <span className="text-muted-foreground">non disponibile</span></span>
            </label>
          ))}
          {!sources.length && <p className="text-[15px] text-muted-foreground">Nessun plugin condivide ancora un riepilogo.</p>}
          <p className="mt-2 text-sm leading-6 text-muted-foreground">Se cambi le fonti, il riepilogo attuale viene eliminato al salvataggio.</p>
        </div>
        <Button type="submit" variant="outline">{saving ? "Salvataggio…" : "Salva"}</Button>
      </fieldset>
    </form>
  );
}
