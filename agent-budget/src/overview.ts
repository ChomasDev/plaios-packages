import type { HomeOverview } from "@plaios/core/domain";

import type { UsageReport } from "./contracts.js";

const DAYS = 30;
const DAY_MS = 86_400_000;
/** Above this share of tokens without a price, the sum is only a lower bound worth telling. */
const NEGLIGIBLE_SHARE = 0.05;

const dollars = new Intl.NumberFormat("it-IT", { style: "currency", currency: "USD", currencyDisplay: "narrowSymbol" });
const compact = new Intl.NumberFormat("it-IT", { notation: "compact", maximumFractionDigits: 1 });
const dayName = new Intl.DateTimeFormat("it-IT", { day: "numeric", month: "long", timeZone: "UTC" });

type Day = Pick<UsageReport["totals"], "estimatedCostUsd" | "inputTokens" | "outputTokens" | "turns">;

/** The last 30 days in one figure and one bar per day. Without any price it counts tokens. */
export function overviewOf({ through, totals, models, history }: UsageReport): HomeOverview | undefined {
  if (!totals.turns) return;

  const isPriced = totals.estimatedCostUsd !== null;
  const measure = (day?: Day) => !day ? 0 : isPriced ? day.estimatedCostUsd ?? 0 : tokensOf(day);
  const say = (day?: Day) => isPriced ? dollars.format(measure(day)) : `${compact.format(measure(day))} token`;

  const byDay = new Map(history.map((entry) => [entry.day, entry]));
  const days = Array.from({ length: DAYS }, (_, index) =>
    new Date(Date.parse(through) - (DAYS - 1 - index) * DAY_MS).toISOString().slice(0, 10));
  const unpriced = models.filter(({ estimatedCostUsd }) => estimatedCostUsd === null).reduce((sum, model) => sum + tokensOf(model), 0);
  const isLowerBound = isPriced && unpriced > tokensOf(totals) * NEGLIGIBLE_SHARE;

  return {
    title: isPriced ? "Costi" : "Consumi",
    value: `${isLowerBound ? "almeno " : ""}${say(totals)}`,
    detail: `Ultimi 30 giorni${isPriced ? " a prezzi di listino" : ""}, oggi ${say(byDay.get(days.at(-1)!))}`,
    trend: days.map((day) => {
      const usage = byDay.get(day);
      const requests = usage?.turns ?? 0;

      return {
        label: day,
        value: measure(usage),
        text: `${dayName.format(new Date(day))}, ${say(usage)}, ${requests === 1 ? "1 richiesta" : `${requests} richieste`}`,
      };
    }),
  };
}

function tokensOf({ inputTokens, outputTokens }: Pick<Day, "inputTokens" | "outputTokens">): number {
  return inputTokens + outputTokens;
}
