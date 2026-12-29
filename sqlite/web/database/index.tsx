"use client";

import {
  Button,
  ConfigurationEditor,
  Empty,
  InstanceSummary,
  MicrofrontendFrame,
  Notice,
  Segmented,
  type MicrofrontendProps,
} from "@plaios/microfrontend";
import { useEffect, useRef, useState } from "react";

import type {
  SQLiteAdminClient,
  SQLitePage,
  SQLiteTableDetails,
  SQLiteTableSummary,
} from "../../src/admin.js";
import { DataTable } from "./data-table.js";
import { QueryConsole, errorMessage } from "./query-console.js";
import { SchemaView } from "./schema-view.js";
import { TableList } from "./table-list.js";

export interface SQLiteMicrofrontendData {
  admin?: SQLiteAdminClient;
  databasePath?: string;
}

const PAGE_SIZE = 50;
const VIEWS = [
  { value: "rows", label: "Righe" },
  { value: "schema", label: "Struttura" },
] as const;

export default function SQLiteDatabaseMicrofrontend({ component, data, onSaveConfig }: MicrofrontendProps<SQLiteMicrofrontendData>) {
  const databasePath = data?.databasePath ?? String(component.config.databasePath ?? "");

  return (
    <MicrofrontendFrame
      component={component}
      title="Database"
      description="I dati che i componenti salvano in SQLite."
    >
      <div className="space-y-10">
        {data?.admin
          ? <Explorer admin={data.admin} databasePath={databasePath} />
          : <Notice>Attiva il componente per sfogliare le tabelle.</Notice>}
        <ConfigurationEditor component={component} onSaveConfig={onSaveConfig} />
        <InstanceSummary component={component} />
      </div>
    </MicrofrontendFrame>
  );
}

function Explorer({ admin, databasePath }: { admin: SQLiteAdminClient; databasePath: string }) {
  // The host rebuilds the client after every call. Reading it through a ref keeps the effects from calling it forever.
  const client = useRef(admin);
  client.current = admin;

  const [tables, setTables] = useState<readonly SQLiteTableSummary[]>();
  const [{ selected, offset }, setPlace] = useState({ selected: "", offset: 0 });
  const [details, setDetails] = useState<SQLiteTableDetails>();
  const [page, setPage] = useState<SQLitePage>();
  const [view, setView] = useState<"rows" | "schema">("rows");
  const [version, setVersion] = useState(0);
  const [error, setError] = useState<string>();
  const table = tables?.find(({ name }) => name === selected);
  const isCurrent = page?.table === selected && page.offset === offset && details?.table.name === selected;

  function reload() {
    setError(undefined);
    setVersion((current) => current + 1);
  }

  useEffect(() => {
    let stale = false;

    client.current.listTables().then(
      (next) => {
        if (stale) return;

        setTables(next);
        setPlace((current) => next.some(({ name }) => name === current.selected)
          ? current
          : { selected: next[0]?.name ?? "", offset: 0 });
      },
      (reason: unknown) => {
        if (!stale) setError(errorMessage(reason));
      },
    );

    return () => { stale = true; };
  }, [version]);

  useEffect(() => {
    if (!selected) return;

    let stale = false;

    Promise.all([
      client.current.describeTable(selected),
      client.current.browseTable(selected, { offset, limit: PAGE_SIZE }),
    ]).then(
      ([nextDetails, nextPage]) => {
        if (stale) return;

        setDetails(nextDetails);
        setPage(nextPage);
      },
      (reason: unknown) => {
        if (!stale) setError(errorMessage(reason));
      },
    );

    return () => { stale = true; };
  }, [selected, offset, tables]);

  return (
    <>
      <section aria-label="Tabelle" className="@container min-w-0">
        <div className="flex items-center justify-between gap-3 pb-4">
          <p className="min-w-0 text-sm text-muted-foreground [overflow-wrap:anywhere]" title={databasePath}>
            {tables ? summary(tables, databasePath) : "Carico le tabelle…"}
          </p>
          <Button variant="ghost" onClick={reload}>Aggiorna</Button>
        </div>
        {error ? <Notice tone="error" className="pb-4">Lettura non riuscita. {error}</Notice> : null}

        {tables && !tables.length ? (
          <Empty title="Nessuna tabella">Le tabelle compaiono quando un componente salva i primi dati.</Empty>
        ) : null}

        {tables?.length ? (
          <div className="grid min-w-0 gap-x-10 gap-y-6 @3xl:grid-cols-[13rem_minmax(0,1fr)]">
            <TableList
              tables={tables}
              selected={selected}
              onSelect={(name) => {
                setPlace({ selected: name, offset: 0 });
                setError(undefined);
              }}
            />
            <div className="@container min-w-0">
              <div className="flex flex-wrap items-center justify-between gap-3 pb-3">
                <div className="min-w-0">
                  <h2 className="text-[17px] leading-6 font-semibold tracking-[-0.015em] [overflow-wrap:anywhere]">{table?.localName}</h2>
                  <p className="text-sm text-muted-foreground">{page && isCurrent ? range(page) : "Carico…"}</p>
                </div>
                <Segmented label="Vista della tabella" value={view} options={VIEWS} onChange={(value) => setView(value)} />
              </div>

              {isCurrent && view === "schema" && details ? <SchemaView details={details} /> : null}

              {isCurrent && view === "rows" && page?.rows.length ? (
                <DataTable key={`${selected}:${offset}`} columns={page.columns} rows={page.rows} />
              ) : null}

              {isCurrent && view === "rows" && page && !page.rows.length ? (
                <Empty title="Tabella vuota">Nessuna riga salvata finora.</Empty>
              ) : null}

              {view === "rows" && page && page.table === selected && page.total > PAGE_SIZE ? (
                <div className="flex justify-end gap-2 pt-3">
                  <Button variant="outline" size="sm" disabled={!isCurrent || offset === 0} onClick={() => setPlace({ selected, offset: Math.max(0, offset - PAGE_SIZE) })}>
                    Precedenti
                  </Button>
                  <Button variant="outline" size="sm" disabled={!isCurrent || offset + PAGE_SIZE >= page.total} onClick={() => setPlace({ selected, offset: offset + PAGE_SIZE })}>
                    Successive
                  </Button>
                </div>
              ) : null}
            </div>
          </div>
        ) : null}
      </section>

      <details className="@container min-w-0">
        <summary className="w-fit rounded-md text-[17px] leading-6 font-semibold tracking-[-0.015em]">Query SQL</summary>
        <QueryConsole admin={admin} onWrite={reload} />
      </details>
    </>
  );
}

function summary(tables: readonly SQLiteTableSummary[], databasePath: string): string {
  const rows = tables.reduce((sum, { rowCount }) => sum + rowCount, 0);
  const counts = `${plural(tables.length, "tabella", "tabelle")}, ${plural(rows, "riga", "righe")}`;
  const file = databasePath.split("/").at(-1);

  return file ? `${counts} in ${file}` : counts;
}

function range({ rows, offset, total }: SQLitePage): string {
  if (total <= PAGE_SIZE) return plural(total, "riga", "righe");

  return `Righe ${offset + 1}–${offset + rows.length} di ${total.toLocaleString("it-IT")}`;
}

function plural(value: number, one: string, many: string): string {
  return `${value.toLocaleString("it-IT")} ${value === 1 ? one : many}`;
}
