import { engagementFields, type Comparison, type Episode, type Metrics } from "./contracts.js";

export function seriesKey(value: string) {
  return value.normalize("NFC").trim().replace(/\s+/gu, " ").toLowerCase();
}

function engagementPercent(metrics: Metrics): number | null {
  if (!metrics.views || engagementFields.some((key) => metrics[key] == null)) return null;

  const interactions = engagementFields.reduce((sum, key) => sum + metrics[key]!, 0);

  return Math.round(10_000 * interactions / metrics.views) / 100;
}

export function compare(episodes: Episode[], windowHours?: number | null): Comparison {
  const entries: Comparison["entries"] = [];

  for (const episode of episodes) {
    const report = episode.reports.find((item) => windowHours == null || item.windowHours === windowHours);
    if (!report) continue;

    entries.push({
      ...report,
      episodeId: episode.id,
      title: episode.title,
      engagementPercent: engagementPercent(report.metrics),
    });
  }

  const hours = entries[0]?.windowHours;
  if (entries.length < 2) {
    return {
      entries,
      viewDifference: null,
      nextExperiment: entries.length
        ? `Try a different hook at the same posting time. Record views after ${hours ? hours + " hours" : "a fixed interval"} for both episodes.`
        : "Choose one hook and record the views at a fixed time after posting to establish a baseline.",
    };
  }

  if (!hours || entries.some((item) => item.windowHours !== hours)) {
    return {
      entries,
      viewDifference: null,
      nextExperiment: "Record views at the same number of hours after posting for both episodes before comparing hooks.",
    };
  }

  entries.sort((a, b) => b.metrics.views - a.metrics.views);
  const [first, second] = entries;
  const viewDifference = first.metrics.views - second.metrics.views;
  const nextExperiment = viewDifference && first.hook
    ? `Retest the opening from “${first.title}” against a new hook. Keep the format and posting time fixed and compare views after ${hours} hours.`
    : `Vary just the hook in the next episode. Keep the format and posting time fixed and compare views after ${hours} hours.`;

  return { entries, viewDifference, nextExperiment };
}
