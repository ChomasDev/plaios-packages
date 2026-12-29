import { useId, useState, type FormEvent } from "react";
import { Button, Input, Segmented, Textarea } from "@plaios/microfrontend";
import type { ProjectInput } from "../../src/index.js";

const kinds = [
  { value: "fact", label: "Fatto" },
  { value: "decision", label: "Decisione" },
  { value: "remind", label: "Promemoria" },
] as const;

type Kind = typeof kinds[number]["value"];

const fieldStyle = "grid min-w-0 content-start gap-1.5 text-sm font-medium";

export function request(action: ProjectInput["action"], id: string | null = null): ProjectInput {
  return {
    action,
    id,
    project: null,
    text: null,
    trigger: null,
    expiresAt: null,
    cooldownHours: null,
  };
}

interface FormProps {
  projects: string[];
  project: string;
  busy: boolean;
  reminder: boolean;
  onClose(): void;
  onSave(input: ProjectInput): void;
}

export function EntryForm({ project, projects, reminder, busy, onClose, onSave }: FormProps) {
  const list = useId();
  const [kind, setKind] = useState<Kind>(reminder ? "remind" : "fact");
  const isReminder = kind === "remind";

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    const data = new FormData(event.currentTarget);
    const input = request(kind);
    input.project = String(data.get("project")).trim() || null;
    input.text = String(data.get("text")).trim();

    if (isReminder) {
      const expiration = String(data.get("expiration"));
      input.trigger = String(data.get("trigger")).trim();
      input.cooldownHours = Number(data.get("cooldown"));
      input.expiresAt = expiration ? new Date(expiration).toISOString() : null;
    }

    onSave(input);
  }

  return (
    <form onSubmit={submit} aria-label="Nuova voce">
      <fieldset disabled={busy} className="max-w-2xl min-w-0 space-y-5">
        <Segmented label="Tipo di voce" value={kind} options={kinds} onChange={(next) => setKind(next)} />

        <label className={fieldStyle}>
          {isReminder ? "Ricordami di" : kind === "decision" ? "Che cosa hai deciso?" : "Che cosa devo ricordare?"}
          <Textarea
            name="text"
            required
            maxLength={isReminder ? 220 : 600}
            placeholder={isReminder ? "Verificare il piano di ripristino" : "Scrivi un dettaglio confermato"}
          />
        </label>

        <div className="grid gap-5 sm:grid-cols-2">
          {isReminder && (
            <label className={fieldStyle}>
              Quando scrivo tutte queste parole
              <Input name="trigger" maxLength={100} required placeholder="versione di prova" />
            </label>
          )}
          <label className={fieldStyle}>
            {isReminder ? "Progetto (facoltativo)" : "Progetto"}
            <Input
              name="project"
              list={list}
              required={!isReminder}
              maxLength={64}
              defaultValue={project}
              placeholder={isReminder ? "Tutti i progetti" : "Scegli o scrivi un nome"}
            />
            <datalist id={list}>
              {projects.map((name) => <option key={name} value={name} />)}
            </datalist>
          </label>
          {isReminder && (
            <>
              <label className={fieldStyle}>
                Ore minime tra due promemoria
                <Input name="cooldown" type="number" defaultValue="24" min="1" max="8760" required />
              </label>
              <label className={fieldStyle}>
                Scadenza
                <Input name="expiration" type="datetime-local" />
                <span className="leading-6 font-normal text-muted-foreground">Se lasci vuoto, tra 90 giorni.</span>
              </label>
            </>
          )}
        </div>

        <div className="flex flex-wrap gap-2">
          <Button type="submit">{busy ? "Salvataggio…" : isReminder ? "Salva promemoria" : "Salva nota"}</Button>
          <Button variant="ghost" onClick={onClose}>Annulla</Button>
        </div>
      </fieldset>
    </form>
  );
}
