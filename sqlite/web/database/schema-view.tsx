import type { SQLiteTableDetails } from "../../src/admin.js";

const HEADINGS = ["Colonna", "Tipo", "Vuoto ammesso", "Predefinito", "Chiave primaria"];

export function SchemaView({ details }: { details: SQLiteTableDetails }) {
  return (
    <div className="space-y-8">
      <div className="overflow-x-auto" tabIndex={0} role="group" aria-label="Colonne della tabella">
        <table className="w-full min-w-max border-collapse text-left text-[13px]">
          <thead className="text-muted-foreground">
            <tr className="border-b">
              {HEADINGS.map((heading) => <th key={heading} className="py-2 pr-6 font-medium">{heading}</th>)}
            </tr>
          </thead>
          <tbody className="divide-y">
            {details.columns.map((column) => (
              <tr key={column.name}>
                <td className="py-2 pr-6 font-mono font-medium">{column.name}</td>
                <td className="py-2 pr-6 font-mono text-muted-foreground">{column.type || "ANY"}</td>
                <td className="py-2 pr-6">{column.nullable ? "Sì" : "No"}</td>
                <td className="max-w-48 truncate py-2 pr-6 font-mono text-muted-foreground">{column.defaultValue ?? ""}</td>
                <td className="py-2 pr-6">{keyLabel(column.primaryKeyPosition, details)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {details.indexes.length ? (
        <section>
          <h3 className="text-[15px] font-semibold">Indici</h3>
          <ul className="mt-1 divide-y text-[13px]">
            {details.indexes.map((index) => (
              <li key={index.name} className="flex flex-wrap justify-between gap-x-6 gap-y-0.5 py-2 [overflow-wrap:anywhere]">
                <code className="min-w-0 font-mono">{index.name}</code>
                <span className="text-muted-foreground">
                  {index.columns.join(", ")}{index.unique ? ", valori unici" : ""}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {details.createSql ? (
        <section>
          <h3 className="text-[15px] font-semibold">Definizione</h3>
          <pre className="mt-2 rounded-xl bg-muted p-4 font-mono text-[13px] leading-5 whitespace-pre-wrap [overflow-wrap:anywhere]">
            <code>{details.createSql}</code>
          </pre>
        </section>
      ) : null}
    </div>
  );
}

/** The position matters only when the key spans several columns. */
function keyLabel(position: number, { columns }: SQLiteTableDetails): string {
  if (!position) return "";

  return columns.filter(({ primaryKeyPosition }) => primaryKeyPosition).length > 1 ? `Sì, ${position}ª` : "Sì";
}
