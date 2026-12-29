"use client";

import { Button, Input, MicrofrontendFrame, Textarea, type MicrofrontendProps } from "@plaios/microfrontend";
import { useEffect, useState, type FormEvent } from "react";
import type { Contact, CrmDashboard, FollowUp, PersonalCrmInput } from "../../src/contracts.js";
import { filterContacts, priorities } from "../../src/view.js";

type Save = (input: PersonalCrmInput) => Promise<boolean>;

function onForm(save: Save, build: (values: Record<string, string>) => PersonalCrmInput) {
  return async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const values = Object.fromEntries(new FormData(form)) as Record<string, string>;
    const input = build(values);
    const saved = await save(input);

    if (saved && input.action !== "update") form.reset();
  };
}

function when(value: string) {
  return new Date(value).toLocaleString("it-IT", { dateStyle: "medium", timeStyle: "short" });
}

export default function PersonalCrmPage({ component, data }: MicrofrontendProps<CrmDashboard>) {
  const [snapshot, setSnapshot] = useState(data);
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string>();
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const actions = data?.actions;
  useEffect(() => setSnapshot(data), [data]);

  const all = snapshot?.contacts ?? [];
  const contacts = filterContacts(all, query);
  const selected = contacts.find(({ id }) => id === selectedId) ?? contacts[0];
  const agenda = snapshot?.priorities ?? [];

  function open(id: string) {
    setSelectedId(id);
    setCreating(false);
    setError("");
  }

  async function save(input?: PersonalCrmInput) {
    if (!actions || busy) return false;

    setBusy(true);
    setError("");
    try {
      if (!input) {
        setSnapshot(await actions.refresh());

        return true;
      }

      const contact = await actions.apply(input);
      setSnapshot((previous) => {
        const contacts = [contact, ...(previous?.contacts ?? []).filter(({ id }) => id !== contact.id)];

        return { ownerConfigured: true, contacts, priorities: priorities(contacts) };
      });
      setQuery("");
      open(contact.id);

      return true;
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : "";

      switch (message) {
        case "Only log interactions that have already happened.":
          setError("La data della conversazione deve essere nel passato.");
          break;
        case "Choose a future time later than the current deadline.":
          setError("Scegli una data futura successiva alla scadenza attuale.");
          break;
        case "This follow-up is already complete.":
          setError("Questo impegno è già concluso. Aggiorna la scheda.");
          break;
        default:
          setError("Non ho potuto confermare la modifica. Aggiorna i contatti e controlla la scheda prima di riprovare.");
      }

      return false;
    } finally {
      setBusy(false);
    }
  }

  return (
    <MicrofrontendFrame
      component={component}
      title="Personal CRM"
      description="Annota conversazioni e impegni. Quando salvi una nota o una scadenza, nessuno riceve un messaggio."
    >
      {!snapshot && <p role="status">Caricamento dei contatti…</p>}
      {snapshot && !snapshot.ownerConfigured && <p>Imposta AGENT_OS_USER_ID per aprire la tua rubrica privata.</p>}
      {snapshot?.ownerConfigured && (
        <fieldset className="crm-workspace" disabled={!actions || busy} aria-busy={busy}>
          <div className="crm-heading">
            <h2>Impegni scaduti e dei prossimi 7 giorni</h2>
            <Button size="sm" variant="outline" onClick={() => void save()}>{busy ? "Aggiornamento…" : "Aggiorna"}</Button>
          </div>
          <div className="crm-agenda">
            {!agenda.length && <p>Nessun impegno scaduto o in scadenza nei prossimi 7 giorni.</p>}
            {agenda.map((item) => (
              <button
                key={item.followUpId}
                className="crm-priority"
                onClick={() => { setQuery(""); open(item.contactId); }}
              >
                <time dateTime={item.dueAt} data-overdue={item.overdue}>
                  {item.overdue && "In ritardo · "}{when(item.dueAt)}
                </time>
                <strong>{item.name}</strong>
                <span>{item.note}</span>
              </button>
            ))}
          </div>
          {error && <p role="alert">{error}</p>}
          <div className="crm-layout">
            <aside>
              <div className="crm-heading">
                <h2>Contatti ({all.length})</h2>
                <Button size="sm" onClick={() => { setCreating(true); setError(""); }}>Nuovo contatto</Button>
              </div>
              <Input
                type="search"
                aria-label="Cerca nei contatti, negli impegni e nella cronologia"
                placeholder="Cerca contatti e note"
                maxLength={200}
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setCreating(false);
                }}
              />
              <nav aria-label="Contatti">
                {contacts.map((contact) => {
                  const count = contact.followUps.filter((item) => !item.completedAt).length;

                  return (
                    <button
                      key={contact.id}
                      aria-current={!creating && selected?.id === contact.id}
                      onClick={() => open(contact.id)}
                    >
                      <strong>{contact.name}</strong>
                      <span>{count} {count === 1 ? "impegno aperto" : "impegni aperti"}</span>
                      {contact.context && <small>{contact.context}</small>}
                    </button>
                  );
                })}
                {!contacts.length && all.length > 0 && <p>Nessun risultato. Prova con un nome o una frase di una nota.</p>}
              </nav>
            </aside>

            {creating || !all.length ? (
              <div className="crm-section">
                <h2>Aggiungi un contatto</h2>
                <ProfileForm save={save} />
                {all.length > 0 && <Button variant="ghost" onClick={() => setCreating(false)}>Annulla</Button>}
              </div>
            ) : selected ? (
              <ContactDetails key={selected.id} contact={selected} save={save} />
            ) : null}
          </div>
        </fieldset>
      )}
    </MicrofrontendFrame>
  );
}

function ProfileForm({ contact, save }: { contact?: Contact; save: Save }) {
  return (
    <form onSubmit={onForm(save, ({ name, context }) => ({
      action: contact ? "update" : "create",
      contactId: contact?.id,
      name,
      relationshipContext: context,
    }))}>
      <label>Nome<Input name="name" required maxLength={120} defaultValue={contact?.name} /></label>
      <label>Contesto<Textarea name="context" maxLength={4000} defaultValue={contact?.context} placeholder="Dove vi siete conosciuti e cosa interessa a questa persona" /></label>
      <Button type="submit">{contact ? "Salva contatto" : "Crea contatto"}</Button>
    </form>
  );
}

function ContactDetails({ contact, save }: { contact: Contact; save: Save }) {
  const contactId = contact.id;
  const open = contact.followUps.filter((item) => !item.completedAt).sort((a, b) => a.dueAt.localeCompare(b.dueAt));
  const history = [
    ...contact.interactions.map(({ occurredAt, note }) => ({ at: occurredAt, label: "Conversazione", note })),
    ...contact.followUps.filter((item) => item.completedAt).map((item) => ({
      at: item.completedAt!,
      label: "Impegno concluso",
      note: [item.note, item.outcome].filter(Boolean).join(" — "),
    })),
    ...contact.followUps.flatMap((item) => item.postponements.map(({ at, from, to }) => ({
      at,
      label: "Impegno rinviato",
      note: `${item.note} · ${when(from)} → ${when(to)}`,
    }))),
  ].sort((a, b) => b.at.localeCompare(a.at));

  return (
    <div className="crm-detail">
      <section className="crm-section">
        <h2>{contact.name}</h2>
        {contact.context && <p className="crm-note">{contact.context}</p>}
        <details>
          <summary>Modifica contatto</summary>
          <ProfileForm contact={contact} save={save} />
        </details>
      </section>
      <section className="crm-section">
        <h3>Impegni aperti</h3>
        {!open.length && <p>Nessun impegno aperto con {contact.name}.</p>}
        {open.map((item) => <Commitment key={item.id} item={item} contactId={contactId} save={save} />)}
        <form onSubmit={onForm(save, ({ note, dueAt, responsible }) => ({
          action: "follow_up",
          contactId,
          note,
          dueAt: new Date(dueAt).toISOString(),
          responsible: responsible === "contact" ? "contact" : "me",
        }))}>
          <label>Impegno<Input required name="note" maxLength={1000} placeholder="Che cosa c’è da fare?" /></label>
          <div className="crm-pair">
            <label>Chi se ne occupa
              <select name="responsible"><option value="me">Io</option><option value="contact">Il contatto</option></select>
            </label>
            <label>Scadenza (ora locale)<Input required type="datetime-local" name="dueAt" /></label>
          </div>
          <Button type="submit">Aggiungi impegno</Button>
        </form>
      </section>

      <section className="crm-section">
        <h3>Cronologia delle conversazioni</h3>
        <form onSubmit={onForm(save, ({ note, occurredAt }) => ({
          action: "interact",
          contactId,
          note,
          occurredAt: occurredAt ? new Date(occurredAt).toISOString() : null,
        }))}>
          <label>Che cosa è successo?<Textarea name="note" maxLength={4000} required placeholder="Annota di cosa avete parlato" /></label>
          <label>Ora locale (lascia vuoto per usare l’ora attuale)<Input type="datetime-local" name="occurredAt" /></label>
          <Button type="submit" variant="outline">Registra conversazione</Button>
        </form>
        <ol>
          {history.map(({ at, label, note }, index) => (
            <li key={at + index}>
              <strong>{label}</strong> <time dateTime={at}>{when(at)}</time>
              <p className="crm-note">{note}</p>
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}

function Commitment({ item, contactId, save }: { item: FollowUp; contactId: string; save: Save }) {
  const target = { contactId, followUpId: item.id };

  return (
    <article>
      <p className="crm-note">{item.note}</p>
      <time dateTime={item.dueAt} data-overdue={Date.parse(item.dueAt) < Date.now()}>
        {item.responsible === "me" ? "Tocca a me" : "In attesa del contatto"} · {when(item.dueAt)}
      </time>
      <div className="crm-options">
        <details>
          <summary>Concludi</summary>
          <form onSubmit={onForm(save, ({ note }) => ({ ...target, action: "complete", note: note.trim() || null }))}>
            <label>Esito (facoltativo)<Input name="note" maxLength={1000} /></label>
            <Button type="submit" size="sm">Segna come concluso</Button>
          </form>
        </details>
        <details>
          <summary>Rinvia</summary>
          <form onSubmit={onForm(save, ({ dueAt }) => ({
            ...target,
            action: "snooze",
            dueAt: new Date(dueAt).toISOString(),
          }))}>
            <label>Nuova scadenza (ora locale)<Input name="dueAt" type="datetime-local" required /></label>
            <Button type="submit" size="sm">Salva scadenza</Button>
          </form>
        </details>
      </div>
    </article>
  );
}
