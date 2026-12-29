import { Button } from "@plaios/microfrontend";
import { Fragment, useState } from "react";

type Row = Record<string, unknown>;

/** Rows with one short line per value. Opening a row shows its values in full. */
export function DataTable({ columns, rows }: { columns: readonly string[]; rows: readonly Row[] }) {
  const [open, setOpen] = useState<number>();

  return (
    <div className="max-h-[36rem] overflow-auto" tabIndex={0} role="group" aria-label="Righe della tabella">
      <table className="w-full min-w-max border-collapse text-left text-[13px]">
        <thead className="sticky top-0 z-10 bg-background text-muted-foreground">
          <tr className="border-b">
            <th className="w-8 py-2"><span className="sr-only">Dettagli</span></th>
            {columns.map((column) => <th key={column} className="py-2 pr-6 font-medium">{column}</th>)}
          </tr>
        </thead>
        <tbody className="divide-y">
          {rows.map((row, index) => (
            <Fragment key={index}>
              <tr>
                <td>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="-ml-2.5"
                    aria-expanded={open === index}
                    aria-label={`Mostra per intero la riga ${index + 1}`}
                    onClick={() => setOpen(open === index ? undefined : index)}
                  >
                    <svg
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                      className={open === index ? "rotate-90" : undefined}
                    >
                      <path d="m9 6 6 6-6 6" />
                    </svg>
                  </Button>
                </td>
                {columns.map((column) => (
                  <td key={column} className="max-w-72 truncate py-2 pr-6 font-mono"><Cell value={row[column]} /></td>
                ))}
              </tr>
              {open === index ? (
                <tr>
                  <td colSpan={columns.length + 1} className="pb-4">
                    <FullRow columns={columns} row={row} />
                  </td>
                </tr>
              ) : null}
            </Fragment>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Stays in view while the table scrolls sideways; the width of zero keeps long values from widening the table. */
function FullRow({ columns, row }: { columns: readonly string[]; row: Row }) {
  return (
    <dl className="sticky left-0 w-0 min-w-[min(100%,calc(100cqw-1px))] space-y-3 pt-1">
      {columns.map((column) => (
        <div key={column}>
          <dt className="text-muted-foreground">{column}</dt>
          <dd className="mt-0.5 font-mono whitespace-pre-wrap [overflow-wrap:anywhere]"><Cell value={row[column]} full /></dd>
        </div>
      ))}
    </dl>
  );
}

function Cell({ value, full = false }: { value: unknown; full?: boolean }) {
  if (value === null || value === undefined) return <span className="text-muted-foreground">vuoto</span>;

  return <>{full ? formatFull(value) : formatValue(value)}</>;
}

function formatValue(value: unknown): string {
  if (value instanceof Uint8Array) return `BLOB, ${value.byteLength} byte`;

  return typeof value === "object" ? JSON.stringify(value) : String(value);
}

/** JSON text is easier to read on several lines. */
function formatFull(value: unknown): string {
  const text = formatValue(value);

  if (!/^\s*[[{]/.test(text)) return text;

  try {
    return JSON.stringify(JSON.parse(text), undefined, 2);
  } catch {
    return text;
  }
}
