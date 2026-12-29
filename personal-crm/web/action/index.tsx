"use client";

import {
  Button,
  CardTitle,
  Empty,
  Input,
  MicrofrontendFrame,
  Notice,
  Select,
  Textarea,
  cn,
  type MicrofrontendProps,
} from "@plaios/microfrontend";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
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

const dateFormat = new Intl.DateTimeFormat("it-IT", {
  weekday: "short",
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
});

function when(value: string) {
  return dateFormat.format(new Date(value));
}

function openCommitments(contact: Contact) {
  return contact.followUps.filter((item) => !item.completedAt);
}

const fieldStyle = "grid min-w-0 content-start gap-1.5 text-sm font-medium";
const summaryStyle = "w-fit rounded-md text-sm leading-6 font-medium";
const rowStyle = "w-full text-left text-[15px] leading-6 outline-none focus-visible:outline-2 focus-visible:outline-ring";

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
  const showDetail = creating || !all.length || Boolean(selectedId);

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
      description="Conversazioni e impegni con le persone che conosci. Nessuno riceve un messaggio da qui."
      actions={all.length > 0 && (
        <>
          <Button variant="ghost" disabled={!actions || busy} onClick={() => void save()}>
            {busy ? "Attendi…" : "Aggiorna"}
          </Button>
          <Button disabled={!actions || busy} onClick={() => { setCreating(true); setError(""); }}>Nuovo contatto</Button>
        </>
      )}
    >
      {!snapshot && <Notice role="status">Caricamento dei contatti…</Notice>}
      {snapshot && !snapshot.ownerConfigured && (
        <Empty title="Manca il proprietario">Imposta AGENT_OS_USER_ID per aprire la tua rubrica privata.</Empty>
      )}
      {error && <Notice tone="error">{error}</Notice>}
      {snapshot?.ownerConfigured && (
        <fieldset className="min-w-0 space-y-12 [overflow-wrap:anywhere]" disabled={!actions || busy} aria-busy={busy}>
          {agenda.length > 0 && (
            <section>
              <CardTitle>Impegni dei prossimi 7 giorni</CardTitle>
              <ul className="mt-1 divide-y">
                {agenda.map((item) => (
                  <li key={item.followUpId}>
                    <button
                      type="button"
                      className={cn(rowStyle, "flex flex-wrap items-baseline justify-between gap-x-8 py-3 hover:text-primary")}
                      onClick={() => { setQuery(""); open(item.contactId); }}
                    >
                      <span className="min-w-0"><strong className="font-semibold">{item.name}</strong>, {item.note}</span>
                      <DueDate at={item.dueAt} />
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {/* Narrow windows show the list or one contact. Wide ones show both. */}
          <div className={cn("grid items-start gap-x-16 gap-y-8", all.length > 0 && "md:grid-cols-[minmax(13rem,18rem)_minmax(0,1fr)]")}>
            {all.length > 0 && (
              <div className={cn("min-w-0 space-y-3", showDetail && "max-md:hidden")}>
                <CardTitle>Contatti</CardTitle>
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
                <nav aria-label="Contatti" className="divide-y md:max-h-[65vh] md:overflow-y-auto">
                  {contacts.map((contact) => {
                    const count = openCommitments(contact).length;

                    return (
                      <button
                        key={contact.id}
                        type="button"
                        className={cn(rowStyle, "block py-3 hover:text-foreground md:text-muted-foreground md:aria-[current=true]:text-foreground")}
                        aria-current={!creating && selected?.id === contact.id}
                        onClick={() => open(contact.id)}
                      >
                        <strong className="block font-semibold">{contact.name}</strong>
                        {contact.context && <span className="block truncate text-sm text-muted-foreground">{contact.context}</span>}
                        {count > 0 && (
                          <span className="block text-sm text-muted-foreground">{count} {count === 1 ? "impegno aperto" : "impegni aperti"}</span>
                        )}
                      </button>
                    );
                  })}
                  {!contacts.length && <p className="py-3 text-[15px] text-muted-foreground">Nessun risultato. Prova con un nome o una frase di una nota.</p>}
                </nav>
              </div>
            )}

            <div className={cn("min-w-0", !showDetail && "max-md:hidden")}>
              {all.length > 0 && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="mb-4 -ml-3 md:hidden"
                  onClick={() => { setSelectedId(undefined); setCreating(false); }}
                >
                  ‹ Tutti i contatti
                </Button>
              )}
              {creating || !all.length ? (
                <section className="max-w-xl">
                  <CardTitle className="mb-5">{all.length ? "Nuovo contatto" : "Aggiungi il primo contatto"}</CardTitle>
                  <ProfileForm save={save} onCancel={all.length ? () => setCreating(false) : undefined} />
                </section>
              ) : selected ? (
                <ContactDetails key={selected.id} contact={selected} save={save} />
              ) : null}
            </div>
          </div>
        </fieldset>
      )}
    </MicrofrontendFrame>
  );
}

function DueDate({ at }: { at: string }) {
  const overdue = Date.parse(at) < Date.now();

  return (
    <time dateTime={at} className={cn("text-sm leading-6 text-muted-foreground", overdue && "font-medium text-destructive")}>
      {overdue && "In ritardo, "}{when(at)}
    </time>
  );
}

function ProfileForm({ contact, save, onCancel }: { contact?: Contact; save: Save; onCancel?: () => void }) {
  return (
    <form className="space-y-5" onSubmit={onForm(save, ({ name, context }) => ({
      action: contact ? "update" : "create",
      contactId: contact?.id,
      name,
      relationshipContext: context,
    }))}>
      <label className={fieldStyle}>Nome<Input name="name" required maxLength={120} defaultValue={contact?.name} /></label>
      <label className={fieldStyle}>Contesto<Textarea name="context" maxLength={4000} defaultValue={contact?.context} placeholder="Dove vi siete conosciuti e che cosa interessa a questa persona" /></label>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant={contact ? "outline" : "default"}>{contact ? "Salva contatto" : "Crea contatto"}</Button>
        {onCancel && <Button variant="ghost" onClick={onCancel}>Annulla</Button>}
      </div>
    </form>
  );
}

function Fold({ title, children }: { title: string; children: ReactNode }) {
  return (
    <details>
      <summary className={summaryStyle}>{title}</summary>
      <div className="max-w-xl pt-4 pb-2">{children}</div>
    </details>
  );
}

function ContactDetails({ contact, save }: { contact: Contact; save: Save }) {
  const contactId = contact.id;
  const open = openCommitments(contact).sort((a, b) => a.dueAt.localeCompare(b.dueAt));
  const history = [
    ...contact.interactions.map(({ occurredAt, note }) => ({ at: occurredAt, label: "Conversazione", note })),
    ...contact.followUps.filter((item) => item.completedAt).map((item) => ({
      at: item.completedAt!,
      label: "Impegno concluso",
      note: [item.note, item.outcome].filter(Boolean).join(": "),
    })),
    ...contact.followUps.flatMap((item) => item.postponements.map(({ at, from, to }) => ({
      at,
      label: "Impegno rinviato",
      note: `${item.note}, da ${when(from)} a ${when(to)}`,
    }))),
  ].sort((a, b) => b.at.localeCompare(a.at));

  return (
    <div className="space-y-10">
      <section className="space-y-3">
        <h2 className="text-xl leading-7 font-semibold tracking-[-0.02em]">{contact.name}</h2>
        {contact.context && <p className="max-w-[65ch] text-[15px] leading-6 whitespace-pre-wrap">{contact.context}</p>}
        <Fold title="Modifica contatto"><ProfileForm contact={contact} save={save} /></Fold>
      </section>
      <section>
        <CardTitle>Impegni aperti</CardTitle>
        {!open.length && <p className="py-3 text-[15px] text-muted-foreground">Nessun impegno aperto con {contact.name}.</p>}
        <div className="mb-3 divide-y">
          {open.map((item) => <Commitment key={item.id} item={item} contactId={contactId} save={save} />)}
        </div>
        <Fold title="Aggiungi un impegno">
          <form className="space-y-5" onSubmit={onForm(save, ({ note, dueAt, responsible }) => ({
            action: "follow_up",
            contactId,
            note,
            dueAt: new Date(dueAt).toISOString(),
            responsible: responsible === "contact" ? "contact" : "me",
          }))}>
            <label className={fieldStyle}>Che cosa c’è da fare?<Input required name="note" maxLength={1000} placeholder="Mandare le foto della cena" /></label>
            <div className="grid gap-5 sm:grid-cols-2">
              <label className={fieldStyle}>Chi se ne occupa
                <Select name="responsible"><option value="me">Io</option><option value="contact">Il contatto</option></Select>
              </label>
              <label className={fieldStyle}>Entro quando<Input required type="datetime-local" name="dueAt" /></label>
            </div>
            <Button type="submit" variant="outline">Aggiungi impegno</Button>
          </form>
        </Fold>
      </section>

      <section>
        <CardTitle className="mb-3">Cronologia</CardTitle>
        <Fold title="Annota una conversazione">
          <form className="space-y-5" onSubmit={onForm(save, ({ note, occurredAt }) => ({
            action: "interact",
            contactId,
            note,
            occurredAt: occurredAt ? new Date(occurredAt).toISOString() : null,
          }))}>
            <label className={fieldStyle}>Di che cosa avete parlato?<Textarea name="note" maxLength={4000} required /></label>
            <label className={fieldStyle}>Quando
              <Input type="datetime-local" name="occurredAt" />
              <span className="leading-6 font-normal text-muted-foreground">Se lasci vuoto, adesso.</span>
            </label>
            <Button type="submit" variant="outline">Registra conversazione</Button>
          </form>
        </Fold>
        <ol className="mt-1 divide-y">
          {history.map(({ at, label, note }, index) => (
            <li key={at + index} className="py-4 text-[15px] leading-6">
              <p className="max-w-[65ch] whitespace-pre-wrap">{note}</p>
              <p className="text-sm leading-6 text-muted-foreground">{label}, <time dateTime={at}>{when(at)}</time></p>
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}

function Commitment({ item, contactId, save }: { item: FollowUp; contactId: string; save: Save }) {
  const [step, setStep] = useState<"complete" | "snooze">();
  const target = { contactId, followUpId: item.id };

  async function saveAndClose(input: PersonalCrmInput) {
    const saved = await save(input);

    if (saved) setStep(undefined);

    return saved;
  }

  return (
    <article className="space-y-3 py-4">
      <div className="flex flex-wrap items-start justify-between gap-x-8 gap-y-3">
        <div className="min-w-0 flex-1 basis-56">
          <p className="max-w-[65ch] text-[15px] leading-6 font-medium whitespace-pre-wrap">{item.note}</p>
          <p className="text-sm leading-6 text-muted-foreground">
            {item.responsible === "me" ? "Tocca a te" : "Tocca al contatto"} · <DueDate at={item.dueAt} />
          </p>
        </div>
        <div className="flex gap-2">
          <Button
            size="sm"
            variant="outline"
            aria-expanded={step === "complete"}
            onClick={() => setStep(step === "complete" ? undefined : "complete")}
          >
            Concludi
          </Button>
          <Button
            size="sm"
            variant="ghost"
            aria-expanded={step === "snooze"}
            onClick={() => setStep(step === "snooze" ? undefined : "snooze")}
          >
            Rinvia
          </Button>
        </div>
      </div>
      {step === "complete" && (
        <form
          className="flex max-w-xl flex-wrap items-end gap-2"
          onSubmit={onForm(saveAndClose, ({ note }) => ({ ...target, action: "complete", note: note.trim() || null }))}
        >
          <label className={cn(fieldStyle, "flex-1 basis-56")}>Com’è andata? (facoltativo)<Input name="note" maxLength={1000} /></label>
          <Button type="submit" size="lg">Segna come concluso</Button>
        </form>
      )}
      {step === "snooze" && (
        <form
          className="flex max-w-xl flex-wrap items-end gap-2"
          onSubmit={onForm(saveAndClose, ({ dueAt }) => ({
            ...target,
            action: "snooze",
            dueAt: new Date(dueAt).toISOString(),
          }))}
        >
          <label className={cn(fieldStyle, "flex-1 basis-56")}>Nuova scadenza<Input name="dueAt" type="datetime-local" required /></label>
          <Button type="submit" size="lg">Rinvia impegno</Button>
        </form>
      )}
    </article>
  );
}
