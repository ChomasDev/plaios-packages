import type { HomeOverview } from "@plaios/core/domain";

import type { RepositoryWatch } from "./manifest.js";
import { runUrl } from "./review.js";

type Item = NonNullable<HomeOverview["items"]>[number];

/** One line per watched repository: what is broken, or the last thing that worked. */
export function overviewOf(watches: readonly RepositoryWatch[]): HomeOverview | undefined {
  if (!watches.length) return;

  const items = watches.map((watch) => itemOf(watch, watches)).sort((a, b) => Number(b.status === "attention") - Number(a.status === "attention"));
  const broken = items.filter(({ status }) => status === "attention").length;
  const isKnown = items.some(({ status }) => status === "ok");

  return {
    title: "Pipeline",
    value: broken ? `${broken} da guardare` : isKnown ? "Tutto a posto" : "In attesa",
    items,
  };
}

function itemOf(watch: RepositoryWatch, all: readonly RepositoryWatch[]): Item {
  const { id, repository, workflow, branch, lastError, runs } = watch;
  const isRepeated = all.filter((other) => other.repository === repository).length > 1;
  const name = repository.split("/")[1]!;
  const title = isRepeated ? [name, workflow, branch].filter(Boolean).join(", ") : name;

  const failed = runs.filter(({ conclusion }) => conclusion !== "success");
  const run = failed[0] ?? runs[0];
  if (!run) return { id, title, status: lastError ? "attention" : "idle", detail: lastError ? "Controllo non riuscito" : "Ancora nessuna esecuzione" };

  const others = failed.length > 1 ? ` e ${failed.length === 2 ? "un altro" : `altri ${failed.length - 1}`}` : "";
  const where = run.branch ? ` su ${run.branch}` : "";

  return {
    id,
    title,
    status: failed.length || lastError ? "attention" : "ok",
    detail: lastError ? "Controllo non riuscito" : failed.length ? `${run.name}${others} non riuscito${where}` : `${run.name}${where}`,
    at: run.at,
    url: runUrl(repository, run.id),
  };
}
