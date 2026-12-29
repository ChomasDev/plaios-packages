import { Button, CardTitle, Input, Label, Notice, Select, Textarea } from "@plaios/microfrontend";
import { useId, useState, type ReactNode } from "react";

import { errorMessage } from "./job-row.js";
import { WEEKDAYS, describeSchedule, toExpression, toSchedule, type Repeat, type Schedule } from "./schedule.js";
import type { Cronjob, NewCronjob } from "./types.js";

const REPEATS: Record<Repeat, string> = {
  daily: "Ogni giorno",
  weekdays: "Dal lunedì al venerdì",
  weekly: "Ogni settimana",
  custom: "Espressione cron",
};
const CRON_FIELDS = "Cinque campi: minuto, ora, giorno del mese, mese, giorno della settimana.";
const MONDAY_FIRST = [1, 2, 3, 4, 5, 6, 0];
const FIRST_SCHEDULE = toSchedule("0 9 * * 1-5");

interface JobFormProps {
  /** The automation to change, or to copy from. */
  source?: Cronjob;
  isCopy?: boolean;
  names: readonly string[];
  timezone: string;
  output: string;
  onSave(job: NewCronjob): Promise<void>;
  onClose(): void;
}

export function JobForm({ source, isCopy, names, timezone: defaultTimezone, output: defaultOutput, onSave, onClose }: JobFormProps) {
  const [name, setName] = useState(source ? source.name + (isCopy ? " (copia)" : "") : "");
  const [prompt, setPrompt] = useState(source?.prompt ?? "");
  const [schedule, setSchedule] = useState(source ? toSchedule(source.cronExpression) : FIRST_SCHEDULE);
  const [timezone, setTimezone] = useState(source?.timezone ?? defaultTimezone);
  const [output, setOutput] = useState(source?.preferredOutputChannel ?? defaultOutput);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const id = useId();
  const isEdit = source !== undefined && !isCopy;
  const cronExpression = toExpression(schedule);
  const nameTaken = names.some((other) => other.toLowerCase() === name.trim().toLowerCase());
  const ready = Boolean(name.trim() && prompt.trim() && cronExpression && !nameTaken);

  function change(next: Partial<Schedule>) {
    setSchedule((current) => ({ ...current, ...next }));
  }

  async function submit() {
    if (!ready || saving) return;

    setSaving(true);
    setError(undefined);

    try {
      await onSave({ name, cronExpression, prompt, timezone, preferredOutputChannel: output });
      onClose();
    } catch (reason) {
      setError(errorMessage(reason));
      setSaving(false);
    }
  }

  return (
    <form
      aria-labelledby={`${id}-title`}
      className="@container max-w-2xl space-y-5"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <CardTitle id={`${id}-title`}>{isEdit ? `Modifica “${source.name}”` : "Nuova automazione"}</CardTitle>

      <Field label="Nome" id={`${id}-name`} note={nameTaken ? "C’è già un’automazione con questo nome." : undefined}>
        <Input
          id={`${id}-name`}
          autoFocus
          value={name}
          aria-invalid={nameTaken}
          placeholder="Notizie del mattino"
          onChange={(event) => setName(event.target.value)}
        />
      </Field>

      <Field label="Cosa deve fare" id={`${id}-prompt`}>
        <Textarea
          id={`${id}-prompt`}
          rows={4}
          value={prompt}
          placeholder="Cerca le novità di oggi sull’intelligenza artificiale e mandami un riassunto."
          onChange={(event) => setPrompt(event.target.value)}
        />
      </Field>

      <div className="grid gap-5 @lg:grid-cols-3">
        <Field label="Quando" id={`${id}-repeat`}>
          <Select
            id={`${id}-repeat`}
            value={schedule.repeat}
            onChange={(event) => change({ repeat: event.target.value as Repeat, custom: cronExpression })}
          >
            {Object.entries(REPEATS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </Select>
        </Field>

        {schedule.repeat === "weekly" ? (
          <Field label="Giorno" id={`${id}-weekday`}>
            <Select id={`${id}-weekday`} value={schedule.weekday} onChange={(event) => change({ weekday: event.target.value })}>
              {MONDAY_FIRST.map((day) => <option key={day} value={day}>{capitalize(WEEKDAYS[day])}</option>)}
            </Select>
          </Field>
        ) : null}

        {schedule.repeat === "custom" ? (
          <Field label="Espressione cron" id={`${id}-cron`} note={describeSchedule(schedule.custom) ?? CRON_FIELDS} className="@lg:col-span-2">
            <Input
              id={`${id}-cron`}
              value={schedule.custom}
              spellCheck={false}
              className="font-mono"
              onChange={(event) => change({ custom: event.target.value })}
            />
          </Field>
        ) : (
          <Field label="Ora" id={`${id}-time`}>
            <Input
              id={`${id}-time`}
              type="time"
              required
              value={schedule.time}
              onChange={(event) => event.target.value && change({ time: event.target.value })}
            />
          </Field>
        )}
      </div>

      <details>
        <summary className="w-fit rounded-md text-sm font-medium text-muted-foreground hover:text-foreground">
          Fuso orario e canale della risposta
        </summary>
        <div className="mt-4 grid gap-5 @lg:grid-cols-2">
          <Field label="Fuso orario" id={`${id}-timezone`}>
            <Input id={`${id}-timezone`} value={timezone} spellCheck={false} onChange={(event) => setTimezone(event.target.value)} />
          </Field>
          <Field label="Canale" id={`${id}-output`}>
            <Input id={`${id}-output`} value={output} spellCheck={false} onChange={(event) => setOutput(event.target.value)} />
          </Field>
        </div>
      </details>

      {error ? <Notice tone="error">Non ho potuto salvare l’automazione. {error}</Notice> : null}

      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={!ready || saving}>{saving ? "Salvo…" : isEdit ? "Salva" : "Crea automazione"}</Button>
        <Button variant="ghost" disabled={saving} onClick={onClose}>Annulla</Button>
      </div>
    </form>
  );
}

function Field({ label, id, note, className = "", children }: {
  label: string;
  id: string;
  note?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={`min-w-0 space-y-1.5 ${className}`}>
      <Label htmlFor={id} className="block">{label}</Label>
      {children}
      {note ? <p role="status" className="text-sm text-muted-foreground">{note}</p> : null}
    </div>
  );
}

function capitalize(word: string): string {
  return word[0].toUpperCase() + word.slice(1);
}
