import { Button, Notice, Textarea } from "@plaios/microfrontend";
import { useState } from "react";

import type { SQLiteAdminClient, SQLiteQueryResult } from "../../src/admin.js";
import { DataTable } from "./data-table.js";

const DEFAULT_QUERY = "SELECT name, type\nFROM sqlite_schema\nORDER BY type, name;";
const MAX_ROWS = 250;

/** Runs SQL. Reads go straight through; anything else asks for a confirmation each time. */
export function QueryConsole({ admin, onWrite }: { admin: SQLiteAdminClient; onWrite(): void }) {
  const [sql, setSql] = useState(DEFAULT_QUERY);
  const [confirmed, setConfirmed] = useState(false);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<SQLiteQueryResult>();
  const [error, setError] = useState<string>();
  const canWrite = Boolean(sql.trim()) && !isReadOnlySql(sql);
  const ready = Boolean(sql.trim()) && !running && (!canWrite || confirmed);

  async function run() {
    if (!ready) return;

    setRunning(true);
    setError(undefined);

    try {
      const next = await admin.execute(sql, { allowWrite: canWrite && confirmed, maxRows: MAX_ROWS });
      setResult(next);
      setConfirmed(false);

      if (next.kind === "changes") onWrite();
    } catch (reason) {
      setResult(undefined);
      setError(errorMessage(reason));
    } finally {
      setRunning(false);
    }
  }

  return (
    <form
      className="mt-4 space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        void run();
      }}
    >
      <Textarea
        value={sql}
        onChange={(event) => {
          setSql(event.target.value);
          setConfirmed(false);
        }}
        onKeyDown={(event) => {
          if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
            event.preventDefault();
            void run();
          }
        }}
        spellCheck={false}
        className="min-h-32 resize-y font-mono text-[13px]"
        aria-label="Query SQL"
      />
      {canWrite ? (
        <label className="flex min-h-8 w-fit items-center gap-2.5 text-[15px] text-warning">
          <input
            type="checkbox"
            checked={confirmed}
            onChange={(event) => setConfirmed(event.target.checked)}
            className="size-4 shrink-0 accent-warning"
          />
          Questa istruzione può modificare i dati. Confermo.
        </label>
      ) : null}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Button type="submit" disabled={!ready}>{running ? "Esecuzione…" : "Esegui"}</Button>
        <p role="status" className="text-sm text-muted-foreground">{result ? outcome(result) : null}</p>
      </div>
      {error ? <Notice tone="error">Query non riuscita. {error}</Notice> : null}
      {result?.rows.length ? <DataTable columns={result.columns} rows={result.rows} /> : null}
    </form>
  );
}

export function errorMessage(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason);
}

function outcome({ kind, rows, changes, lastInsertRowid, durationMs }: SQLiteQueryResult): string {
  const duration = `${durationMs.toLocaleString("it-IT", { maximumFractionDigits: 2 })} ms`;

  if (kind === "rows") {
    const count = rows.length === 1 ? "1 riga" : `${rows.length} righe`;

    return `${rows.length === MAX_ROWS ? `Prime ${count}` : count} in ${duration}`;
  }

  const count = changes === 1 ? "1 riga modificata" : `${changes} righe modificate`;

  return `${count} in ${duration}${lastInsertRowid ? `. Ultimo ID inserito: ${lastInsertRowid}` : ""}`;
}

function isReadOnlySql(sql: string): boolean {
  const normalized = sql.replace(/^(?:\s|--[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)+/, "").trim();
  const keyword = /^[A-Za-z]+/.exec(normalized)?.[0]?.toUpperCase();

  return keyword === "SELECT" || keyword === "PRAGMA" || keyword === "EXPLAIN";
}
