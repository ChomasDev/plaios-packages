import { useId, useState, type FormEvent } from "react";
import { Button, Input, Textarea } from "@plaios/microfrontend";
import type { ProjectInput } from "../../src/index.js";

type Kind = "fact" | "decision" | "remind";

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
    <form className="pb-editor" onSubmit={submit} aria-label="Nuova voce">
      <fieldset disabled={busy}>
        <legend className="sr-only">Cosa vuoi far ricordare all’agente?</legend>
        <div className="pb-options">
          {(["fact", "decision", "remind"] as const).map((value) => (
            <label key={value}>
              <input
                type="radio"
                name="kind"
                value={value}
                checked={kind === value}
                onChange={() => setKind(value)}
              />
              {{ fact: "Fatto", decision: "Decisione", remind: "Promemoria" }[value]}
            </label>
          ))}
        </div>

        <div className="pb-fields">
          <label>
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
            <label>
              Quando uso tutte queste parole
              <Input name="trigger" maxLength={100} required placeholder="Versione di prova" />
            </label>
          )}
        </div>

        <label>
          {isReminder ? "Ricordami di" : kind === "decision" ? "Che cosa hai deciso?" : "Che cosa devo ricordare?"}
          <Textarea
            name="text"
            required
            maxLength={isReminder ? 220 : 600}
            placeholder={isReminder ? "Verificare il piano di ripristino" : "Scrivi un dettaglio confermato"}
          />
        </label>

        {isReminder && (
          <div className="pb-fields">
            <label>
              Ore minime tra due promemoria
              <Input name="cooldown" type="number" defaultValue="24" min="1" max="8760" required />
            </label>
            <label>
              Scadenza (predefinita tra 90 giorni)
              <Input name="expiration" type="datetime-local" />
            </label>
          </div>
        )}

        <div className="pb-actions">
          <Button type="submit">{isReminder ? "Salva promemoria" : "Salva nota"}</Button>
          <Button variant="ghost" onClick={onClose}>Annulla</Button>
        </div>
      </fieldset>
    </form>
  );
}
