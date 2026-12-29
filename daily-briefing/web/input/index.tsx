"use client";

import { Button, Input, MicrofrontendFrame, type MicrofrontendProps } from "@plaios/microfrontend";
import { useState } from "react";
import type { BriefingData, BriefingSettings, BriefingSnapshot } from "../../src/index.js";

const results = {
  unchanged: "Nessuna novità",
  pending: "Consegna non confermata",
  sent: "Inoltrato al canale di destinazione",
  failed: "Invio non riuscito o non confermato",
  saved: "Salvato in privato",
};
const statusLabels = {
  attention: "Da verificare",
  busy: "In corso",
  ok: "Aggiornamento",
  idle: "Nessuna attività",
};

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

export default function BriefingPage({ component, data }: MicrofrontendProps<BriefingData>) {
  return (
    <MicrofrontendFrame
      component={component}
      title="Riepilogo giornaliero"
      description="Controlla le priorità delle fonti selezionate. “Genera ora” salva un riepilogo privato senza inviare notifiche."
    >
      {!data ? <p role="status">Caricamento del riepilogo…</p> : !data.configured || !data.snapshot ? (
        <p>Imposta AGENT_OS_USER_ID sul server per attivare il tuo riepilogo privato.</p>
      ) : (
        <Reader key={component.instanceId} data={data} initial={data.snapshot} />
      )}
    </MicrofrontendFrame>
  );
}

function Reader({ data, initial }: { data: BriefingData; initial: BriefingSnapshot }) {
  const [result, setResult] = useState<{ from: BriefingSnapshot; value: BriefingSnapshot }>();
  const snapshot = result?.from === initial ? result.value : initial;
  const [busy, setBusy] = useState<"generate" | "save" | "refresh">();
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const { latest, settings, lastCheck } = snapshot;
  const { actions, sources } = data;
  const disabled = Boolean(busy || !actions);

  async function update(
    action: "generate" | "save" | "refresh",
    apply: () => Promise<BriefingSnapshot>,
  ) {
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
    <div className="daily-briefing" aria-busy={Boolean(busy)}>
      <section>
        <div className="briefing-heading">
          <h2>Ultimo riepilogo</h2>
          <div className="briefing-actions">
            <Button
              variant="outline"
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
          </div>
        </div>
        {data.error && <p role="alert" className="briefing-error">{errorMessage(data.error)}</p>}
        {error && <p role="alert" className="briefing-error">{error}</p>}
        {latest && (
          <p>
            <time dateTime={latest.generatedAt}>
              {new Intl.DateTimeFormat("it-IT", {
                timeZone: settings.timezone,
                dateStyle: "long",
                timeStyle: "short",
              }).format(new Date(latest.generatedAt))}
            </time>{" "}
            ({settings.timezone})
          </p>
        )}
        {latest?.highlights.length ? (
          <ol className="briefing-highlights" aria-live="polite">
            {latest.highlights.map(({ instanceId, title, status, details }) => (
              <li key={instanceId} data-state={status}>
                <span>{statusLabels[status]}</span>
                <div>
                  <h3>{title}</h3>
                  <ul>{details.map((detail) => <li key={detail}>{detail}</li>)}</ul>
                </div>
              </li>
            ))}
          </ol>
        ) : (
          <div className="briefing-empty" role="status">
            <h3>{latest ? "Nessuna novità" : "Il tuo primo riepilogo"}</h3>
            <p>
              {settings.sources?.length === 0
                ? "Seleziona almeno una fonte e salva le impostazioni per includerne gli aggiornamenti."
                : latest ? "Le fonti selezionate non segnalano aggiornamenti. Per ora non devi fare nulla."
                  : "Scegli le fonti e salva le impostazioni. Puoi generare il riepilogo anche senza attivare la programmazione."}
            </p>
          </div>
        )}
      </section>
      <aside>
        <h2>Programmazione giornaliera</h2>
        <p>
          {!settings.enabled ? "Disattivata. Puoi generare un riepilogo quando vuoi."
            : data.listening ? "Attiva alle " + settings.time + " (" + settings.timezone + ")"
              : "Controlli sospesi. Riprenderanno quando il servizio sarà di nuovo attivo."}
        </p>
        {lastCheck && (
          <p className={lastCheck.result === "failed" ? "briefing-error" : ""}>
            Ultimo controllo del{" "}
            <time dateTime={lastCheck.date}>{calendarDate.format(new Date(lastCheck.date))}</time>.
            {" "}{results[lastCheck.result]}.
          </p>
        )}
        <Preferences
          key={JSON.stringify(settings)}
          settings={settings}
          sources={sources}
          disabled={disabled}
          save={(next) => actions && void update("save", () => actions.save(next))}
        />
        {notice && <p role="status">{notice}</p>}
      </aside>
    </div>
  );
}

function Preferences({ settings, sources, disabled, save }: {
  settings: BriefingSettings;
  sources: BriefingData["sources"];
  disabled: boolean;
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
      <fieldset disabled={disabled}>
        <legend className="sr-only">Riepilogo automatico</legend>
        <label className="briefing-check">
          <input type="checkbox" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} />
          Genera un riepilogo ogni giorno
        </label>
        <div className="briefing-time">
          <label>Ora locale<Input required type="time" name="time" defaultValue={settings.time} /></label>
          <label>Fuso orario
            <Input required name="timezone" maxLength={80} defaultValue={settings.timezone} placeholder="Europe/Rome" />
          </label>
        </div>
        {enabled && <p>Se l’orario è già passato, il primo controllo può avvenire oggi stesso.</p>}
        <label className="briefing-check">
          <input type="checkbox" checked={notify} onChange={(event) => setNotify(event.target.checked)} />
          Avvisami quando il riepilogo cambia
        </label>
        {notify && (
          <label>Canale privato di destinazione
            <Input
              name="channel"
              required
              maxLength={64}
              pattern="[a-zA-Z0-9_][a-zA-Z0-9_.\-]*"
              defaultValue={settings.preferredOutputChannel ?? ""}
            />
          </label>
        )}
        <p>
          {notify
            ? "Usa un canale già configurato che puoi leggere solo tu. Le notifiche richiedono la programmazione attiva."
            : "Nessuna notifica. Puoi leggere qui gli aggiornamenti salvati."}
        </p>
      </fieldset>
      <fieldset disabled={disabled}>
        <legend>Fonti</legend>
        <label className="briefing-check">
          <input
            type="checkbox"
            checked={selected === null}
            onChange={(event) => setSelected(event.target.checked ? null : available)}
          />
          Includi tutte le fonti presenti e future
        </label>
        <div className="briefing-sources">
          {sources.map(({ instanceId, title }) => (
            <label key={instanceId} className="briefing-check">
              <input
                type="checkbox"
                checked={selected === null || selected.includes(instanceId)}
                onChange={() => toggle(instanceId)}
              />
              <span>{title}<small>{instanceId}</small></span>
            </label>
          ))}
          {missing.map((id) => (
            <label key={id} className="briefing-check">
              <input type="checkbox" checked onChange={() => toggle(id)} />
              <span>{id}<small>Non disponibile</small></span>
            </label>
          ))}
        </div>
        {!sources.length && <p>Vedrai qui le fonti quando i plugin condivideranno i loro riepiloghi con Main.</p>}
        <p>Se cambi le fonti, al salvataggio il riepilogo precedente sarà eliminato.</p>
      </fieldset>
      <Button type="submit" disabled={disabled}>Salva impostazioni</Button>
    </form>
  );
}
