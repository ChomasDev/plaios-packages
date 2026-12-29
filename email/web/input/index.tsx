"use client";

import { useId, useState, type FormEvent } from "react";
import {
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  ConfigurationEditor,
  Empty,
  Input,
  InstanceSummary,
  Label,
  MicrofrontendFrame,
  Notice,
  Segmented,
  type MicrofrontendProps,
} from "@plaios/microfrontend";

type Provider = "google" | "outlook" | "imap";

interface AccountStatus {
  id: string;
  label: string;
  provider: Provider;
  user: string;
  host: string;
  mailbox: string;
  enabled: boolean;
  state: "connecting" | "watching" | "error" | "off";
  error?: string;
  lastCheckedAt?: string;
}

interface EmailSummary {
  id: string;
  account: string;
  from: string;
  subject: string;
  date: string;
  category: string;
  importance: number;
  important: boolean;
  snippet: string;
  notified: boolean;
}

interface NewAccount {
  label: string;
  provider: Provider;
  user: string;
  auth: "password" | "oauth2";
  password?: string;
  clientId?: string;
  clientSecret?: string;
  refreshToken?: string;
  tenant?: string;
  host?: string;
  port?: number;
  secure?: boolean;
  mailbox?: string;
}

interface EmailData {
  outputChannel: string;
  categories: string[];
  threshold: number;
  system1: boolean;
  accounts: AccountStatus[];
  emails: EmailSummary[];
  actions: {
    addAccount(input: NewAccount): Promise<EmailData>;
    removeAccount(id: string): Promise<EmailData>;
    setEnabled(id: string, enabled: boolean): Promise<EmailData>;
  };
}

const IMAP_PORT = 993;

const STATE: Record<AccountStatus["state"], { label: string; dot: string }> = {
  watching: { label: "Collegata", dot: "bg-success" },
  connecting: { label: "Connessione in corso", dot: "bg-warning" },
  error: { label: "Non collegata", dot: "bg-destructive" },
  off: { label: "In pausa", dot: "bg-input" },
};

/** The default categories. A category the owner adds shows as written. */
const CATEGORY: Record<string, string> = {
  work: "Lavoro",
  personal: "Personale",
  finance: "Finanza",
  bills: "Bollette",
  travel: "Viaggi",
  shopping: "Acquisti",
  newsletter: "Newsletter",
  social: "Social",
  notifications: "Notifiche",
  security: "Sicurezza",
  spam: "Spam",
  other: "Altro",
};

const PROVIDERS = [
  { value: "google", label: "Gmail" },
  { value: "outlook", label: "Outlook" },
  { value: "imap", label: "Altro (IMAP)" },
] as const;

const LOGINS = [
  { value: "password", label: "Password per app" },
  { value: "oauth2", label: "OAuth2" },
] as const;

export default function EmailMicrofrontend({ component, data, onSaveConfig }: MicrofrontendProps<EmailData>) {
  const [view, setView] = useState<EmailData>();
  const [error, setError] = useState<string>();
  const [isAdding, setIsAdding] = useState(false);
  const current = view ?? data;

  async function run(action: () => Promise<EmailData>): Promise<boolean> {
    setError(undefined);

    try {
      setView(await action());
      return true;
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
      return false;
    }
  }

  async function add(actions: EmailData["actions"], input: NewAccount): Promise<void> {
    if (await run(() => actions.addAccount(input))) setIsAdding(false);
  }

  return (
    <MicrofrontendFrame
      component={component}
      title="Email"
      description="PLAIOS smista ogni nuova email, ricorda quelle importanti e ti avvisa."
      actions={current && !isAdding ? (
        <Button variant={current.accounts.length ? "outline" : "default"} onClick={() => setIsAdding(true)}>Aggiungi casella</Button>
      ) : null}
    >
      <div className="space-y-10">
        {error ? <Notice tone="error">{error}</Notice> : null}
        {current && isAdding ? (
          <AddAccount onAdd={(input) => add(current.actions, input)} onCancel={() => setIsAdding(false)} />
        ) : null}
        {current ? <Mailboxes data={current} run={run} /> : (
          <section className="space-y-1">
            <CardTitle className="flex items-center gap-2.5">
              <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-input" />
              Non attivo
            </CardTitle>
            <CardDescription className="max-w-[65ch]">
              Scegli nelle impostazioni dove ricevere gli avvisi e la chiave che protegge le password, poi aggiungi qui le tue caselle.
            </CardDescription>
          </section>
        )}
        {current?.accounts.length ? <LatestEmails data={current} /> : null}
        <ConfigurationEditor component={component} onSaveConfig={onSaveConfig} />
        <InstanceSummary component={component} />
      </div>
    </MicrofrontendFrame>
  );
}

function Mailboxes({ data, run }: { data: EmailData; run(action: () => Promise<EmailData>): Promise<boolean> }) {
  const { accounts, actions, system1 } = data;

  return (
    <Card>
      <CardHeader>
        <CardTitle>Caselle</CardTitle>
        {system1 ? null : <CardDescription>Manca il modello rapido: per ora ogni email conta come importante.</CardDescription>}
      </CardHeader>
      <CardContent>
        {accounts.length ? (
          <ul className="divide-y">
            {accounts.map((account) => (
              <Mailbox
                key={account.id}
                account={account}
                onToggle={() => run(() => actions.setEnabled(account.id, !account.enabled))}
                onRemove={() => run(() => actions.removeAccount(account.id))}
              />
            ))}
          </ul>
        ) : (
          <Empty title="Nessuna casella collegata" className="py-0">
            Aggiungi Gmail, Outlook o un’altra casella IMAP. PLAIOS legge solo le email che arrivano da quel momento.
          </Empty>
        )}
      </CardContent>
    </Card>
  );
}

function Mailbox({ account, onToggle, onRemove }: { account: AccountStatus; onToggle(): Promise<boolean>; onRemove(): Promise<boolean> }) {
  const [isBusy, setIsBusy] = useState(false);
  const { label, dot } = STATE[account.state];

  async function act(action: () => Promise<boolean>): Promise<void> {
    setIsBusy(true);
    await action();
    setIsBusy(false);
  }

  function remove() {
    if (window.confirm(`Rimuovere ${account.label}? PLAIOS smette di leggerla ed elimina le email che ha salvato. La casella non cambia.`)) {
      void act(onRemove);
    }
  }

  return (
    <li className="flex flex-wrap items-center gap-x-6 gap-y-2 py-3">
      <div className="min-w-0 flex-1 basis-60">
        <p className="text-[15px] font-medium [overflow-wrap:anywhere]">{account.label}</p>
        <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">
          {account.user} su {account.host}, cartella {account.mailbox}
        </p>
        {account.error ? <Notice tone="error" className="text-sm">{account.error}</Notice> : null}
      </div>
      <span className="flex items-center gap-2 text-sm">
        <span aria-hidden="true" className={`size-2 rounded-full ${dot}`} />
        {label}
      </span>
      <div className="-mx-3 flex gap-1">
        <Button size="sm" variant="ghost" disabled={isBusy} onClick={() => void act(onToggle)}>
          {account.enabled ? "Metti in pausa" : "Riprendi"}
        </Button>
        <Button size="sm" variant="ghost" disabled={isBusy} onClick={remove}>Rimuovi</Button>
      </div>
    </li>
  );
}

function LatestEmails({ data }: { data: EmailData }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Ultime email</CardTitle>
        <CardDescription>
          Dal {Math.round(data.threshold * 100)}% di importanza in su, PLAIOS le ricorda e ti avvisa su {data.outputChannel}.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {data.emails.length ? (
          <ul className="divide-y">
            {data.emails.map((email) => (
              <li key={email.id} className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-0.5 py-3">
                <div className="min-w-0 flex-1 basis-72">
                  <p className={`text-[15px] [overflow-wrap:anywhere] ${email.important ? "font-semibold" : ""}`}>{email.subject}</p>
                  <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">
                    {email.from}, {localTime(email.date)}, {email.account}
                  </p>
                </div>
                <p className="text-sm text-muted-foreground">
                  {CATEGORY[email.category] ?? email.category}, {Math.round(email.importance * 100)}%
                  {email.notified ? <span className="text-foreground">, ti ho avvisato</span> : null}
                </p>
              </li>
            ))}
          </ul>
        ) : (
          <Empty title="Ancora nessuna email" className="py-0">Le nuove email compaiono qui appena arrivano.</Empty>
        )}
      </CardContent>
    </Card>
  );
}

/** Google and Outlook fill the server; IMAP asks for it. Passwords are app passwords; OAuth needs your own app's client and a refresh token. */
function AddAccount({ onAdd, onCancel }: { onAdd(input: NewAccount): Promise<void>; onCancel(): void }) {
  const [form, setForm] = useState<NewAccount>({ label: "", provider: "google", user: "", auth: "password" });
  const [isBusy, setIsBusy] = useState(false);
  const set = (fields: Partial<NewAccount>) => setForm((previous) => ({ ...previous, ...fields }));

  function chooseProvider(provider: Provider) {
    if (provider === "google") set({ provider });
    else set({ provider, auth: provider === "outlook" ? "oauth2" : "password" });
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setIsBusy(true);
    await onAdd(form);
    setIsBusy(false);
  }

  return (
    <form onSubmit={(event) => void submit(event)} className="space-y-5">
      <div className="space-y-1">
        <CardTitle>Nuova casella</CardTitle>
        <CardDescription className="max-w-[65ch]">
          PLAIOS prova l’accesso prima di salvare. Password e token restano cifrati e non vengono più mostrati.
        </CardDescription>
      </div>
      <Segmented label="Servizio" value={form.provider} options={PROVIDERS} onChange={chooseProvider} />
      <div className="grid gap-x-8 gap-y-4 sm:grid-cols-2">
        <Field label="Nome" value={form.label} onChange={(label) => set({ label })} placeholder="Posta di lavoro" />
        <Field label="Indirizzo email" type="email" value={form.user} onChange={(user) => set({ user })} placeholder="nome@example.com" required />
        {form.provider === "imap" ? (
          <>
            <Field label="Server IMAP" value={form.host ?? ""} onChange={(host) => set({ host })} placeholder="imap.example.com" required />
            <Field
              label="Porta"
              type="number"
              value={String(form.port ?? IMAP_PORT)}
              onChange={(port) => set({ port: Number(port) || IMAP_PORT })}
            />
          </>
        ) : null}
      </div>
      {form.provider === "imap" ? null : (
        <Segmented label="Tipo di accesso" value={form.auth} options={LOGINS} onChange={(auth) => set({ auth })} />
      )}
      <div className="grid gap-x-8 gap-y-4 sm:grid-cols-2">
        {form.auth === "password" ? (
          <Field
            label={form.provider === "imap" ? "Password" : "Password per app"}
            hint={form.provider === "google" ? "La crei nel tuo account Google, in Sicurezza, Password per le app." : undefined}
            type="password"
            value={form.password ?? ""}
            onChange={(password) => set({ password })}
            required
          />
        ) : (
          <>
            <Field label="ID client" value={form.clientId ?? ""} onChange={(clientId) => set({ clientId })} required />
            <Field
              label="Segreto client"
              hint="Solo se la tua app ne ha uno."
              type="password"
              value={form.clientSecret ?? ""}
              onChange={(clientSecret) => set({ clientSecret })}
            />
            <Field
              label="Token di aggiornamento"
              type="password"
              value={form.refreshToken ?? ""}
              onChange={(refreshToken) => set({ refreshToken })}
              required
            />
            {form.provider === "outlook" ? (
              <Field
                label="Tenant"
                hint="Vuoto per gli account personali."
                value={form.tenant ?? ""}
                onChange={(tenant) => set({ tenant })}
                placeholder="common"
              />
            ) : null}
          </>
        )}
      </div>
      <div className="flex gap-2">
        <Button type="submit" disabled={isBusy}>{isBusy ? "Connessione…" : "Collega casella"}</Button>
        <Button variant="ghost" disabled={isBusy} onClick={onCancel}>Annulla</Button>
      </div>
    </form>
  );
}

function Field({ label, hint, value, onChange, type = "text", placeholder, required }: {
  label: string;
  hint?: string;
  value: string;
  onChange(value: string): void;
  type?: string;
  placeholder?: string;
  required?: boolean;
}) {
  const id = useId();

  return (
    <div className="space-y-1.5">
      <Label htmlFor={id} className="block">{label}</Label>
      <Input
        id={id}
        type={type}
        value={value}
        placeholder={placeholder}
        required={required}
        autoComplete={type === "password" ? "new-password" : "off"}
        aria-describedby={hint ? `${id}-hint` : undefined}
        onChange={(event) => onChange(event.target.value)}
      />
      {hint ? <p id={`${id}-hint`} className="text-[13px] leading-5 text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

function localTime(iso: string): string {
  return new Date(iso).toLocaleString("it-IT", { dateStyle: "medium", timeStyle: "short" });
}
