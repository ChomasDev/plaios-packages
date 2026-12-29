export const WEEKDAYS = ["domenica", "lunedì", "martedì", "mercoledì", "giovedì", "venerdì", "sabato"] as const;

const MONTHS = [
  "gennaio", "febbraio", "marzo", "aprile", "maggio", "giugno",
  "luglio", "agosto", "settembre", "ottobre", "novembre", "dicembre",
] as const;
const ENGLISH_DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const WORKDAYS = "1-5";

export type Repeat = "daily" | "weekdays" | "weekly" | "custom";

export interface Schedule {
  repeat: Repeat;
  time: string;
  weekday: string;
  custom: string;
}

/** The cron expression for the choices in the form. */
export function toExpression({ repeat, time, weekday, custom }: Schedule): string {
  if (repeat === "custom") return custom.trim();

  const [hour, minute] = time.split(":").map(Number);
  const days = { daily: "*", weekdays: WORKDAYS, weekly: weekday }[repeat];

  return `${minute} ${hour} * * ${days}`;
}

/** The form choices behind an expression. One the form cannot offer stays an expression. */
export function toSchedule(expression: string): Schedule {
  const custom = expression.trim();
  const [, minute, hour, days] = /^(\d{1,2}) (\d{1,2}) \* \* (\*|1-5|[0-6])$/.exec(custom) ?? [];

  if (!days) return { repeat: "custom", time: "09:00", weekday: "1", custom };

  const repeat = days === "*" ? "daily" : days === WORKDAYS ? "weekdays" : "weekly";

  return { repeat, time: `${pad(hour)}:${pad(minute)}`, weekday: repeat === "weekly" ? days : "1", custom };
}

/** Common schedules as a person would say them. Anything else returns undefined and stays an expression. */
export function describeSchedule(expression: string): string | undefined {
  const fields = expression.trim().toLowerCase().split(/\s+/);

  if (fields.length !== 5) return undefined;

  const [minute, hour, date, month, weekday] = fields;
  const everyDay = date === "*" && month === "*" && weekday === "*";

  if (everyDay && hour === "*") return describeMinutes(minute);

  if (!isWithin(minute, 59)) return undefined;

  const hourStep = stepOf(hour);

  if (hourStep) return everyDay && minute === "0" ? `Ogni ${hourStep} ore` : undefined;

  const hours = hour.split(",");

  if (!hours.every((value) => isWithin(value, 23))) return undefined;

  const day = describeDay(date, month, weekday);

  if (!day) return undefined;

  return `${day} alle ${joinWords(hours.map((value) => `${pad(value)}:${pad(minute)}`))}`;
}

function describeMinutes(minute: string): string | undefined {
  if (minute === "*") return "Ogni minuto";

  if (minute === "0") return "Ogni ora";

  const step = stepOf(minute);

  if (step) return `Ogni ${step} minuti`;

  return isWithin(minute, 59) ? `Ogni ora, al minuto ${Number(minute)}` : undefined;
}

function describeDay(date: string, month: string, weekday: string): string | undefined {
  if (date === "*" && month === "*") return describeWeekday(weekday);

  if (weekday !== "*" || !isWithin(date, 31) || date === "0") return undefined;

  if (month === "*") return `Il giorno ${Number(date)} di ogni mese`;

  const name = isWithin(month, 12) ? MONTHS[Number(month) - 1] : undefined;

  return name && `Ogni anno il ${Number(date)} ${name}`;
}

function describeWeekday(weekday: string): string | undefined {
  if (weekday === "*") return "Ogni giorno";

  if (weekday === WORKDAYS || weekday === "mon-fri") return "Dal lunedì al venerdì";

  const names = weekday.split(",").map((value) => {
    const position = ENGLISH_DAYS.indexOf(value);

    if (position >= 0) return WEEKDAYS[position];

    // Cron accepts both 0 and 7 for Sunday.
    return isWithin(value, 7) ? WEEKDAYS[Number(value) % 7] : undefined;
  });

  return names.every((name) => name !== undefined) ? `Ogni ${joinWords(names)}` : undefined;
}

function stepOf(field: string): number | undefined {
  const step = /^\*\/(\d{1,2})$/.exec(field)?.[1];

  return step && Number(step) > 1 ? Number(step) : undefined;
}

function isWithin(value: string, maximum: number): boolean {
  return /^\d{1,2}$/.test(value) && Number(value) <= maximum;
}

function pad(value: string): string {
  return value.padStart(2, "0");
}

function joinWords(words: readonly string[]): string {
  return words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} e ${words.at(-1)}`;
}
