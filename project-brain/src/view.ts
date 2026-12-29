import type { Entry, Turn } from "./store.js";
import { branches, clip, status } from "./topics.js";

export function publicEntry(entry: Entry, now: Date) {
  return {
    id: entry.id,
    kind: entry.kind,
    project: entry.project,
    text: entry.text,
    trigger: entry.trigger,
    cooldownHours: entry.cooldownHours,
    expiresAt: entry.expiresAt?.toISOString(),
    lastShown: entry.lastShown?.toISOString(),
    status: status(entry, now),
    createdAt: entry.createdAt.toISOString(),
  };
}

export function snapshot(entries: readonly Entry[], turns: readonly Turn[], now: Date) {
  const notes = entries.map((entry) => publicEntry(entry, now));
  const names = new Set(entries.map(({ project }) => project).filter((name) => name !== null));
  const projects = [...names].map((name) => {
    const rows = entries.filter((entry) => entry.project === name);

    return {
      name,
      facts: rows.filter((entry) => entry.kind === "fact").length,
      decisions: rows.filter((entry) => entry.kind === "decision").length,
      reminders: rows.filter((entry) => entry.kind === "reminder").length,
    };
  });

  return {
    projects,
    entries: notes,
    branches: branches(turns).map(([head, ...rest]) => ({
      id: head.branchId,
      title: clip((rest.at(-1) ?? head).question, 75),
      project: head.project,
      count: rest.length + 1,
      updatedAt: head.recordedAt.toISOString(),
    })),
  };
}

export function openBranch(turns: readonly Turn[], id: string) {
  return turns
    .filter((turn) => turn.branchId === id)
    .reverse()
    .map((turn) => ({
      question: turn.question,
      answer: turn.answer,
      at: turn.recordedAt.toISOString(),
    }));
}

export type Snapshot = ReturnType<typeof snapshot>;
export type BranchTurns = ReturnType<typeof openBranch>;
