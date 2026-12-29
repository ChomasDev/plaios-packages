import { Select, cn } from "@plaios/microfrontend";

import type { SQLiteTableSummary } from "../../src/admin.js";

interface TableListProps {
  tables: readonly SQLiteTableSummary[];
  selected: string;
  onSelect(name: string): void;
}

/** The tables by owner: a list beside the rows where there is room, a menu above them where there is not. */
export function TableList({ tables, selected, onSelect }: TableListProps) {
  const groups = groupTables(tables);

  return (
    <>
      <Select
        aria-label="Tabella"
        className="@3xl:hidden"
        value={selected}
        onChange={(event) => onSelect(event.target.value)}
      >
        {groups.map(({ namespace, tables: group }) => (
          <optgroup key={namespace} label={namespace}>
            {group.map(({ name, localName, rowCount }) => <option key={name} value={name}>{localName} ({rowCount})</option>)}
          </optgroup>
        ))}
      </Select>
      <nav aria-label="Tabelle" className="hidden max-h-[40rem] space-y-4 overflow-y-auto pr-3 @3xl:block">
        {groups.map(({ namespace, tables: group }) => (
          <div key={namespace}>
            <p className="truncate text-[13px] text-muted-foreground" title={namespace}>{namespace}</p>
            <ul>
              {group.map(({ name, localName, rowCount }) => (
                <li key={name}>
                  <button
                    type="button"
                    aria-current={name === selected ? "true" : undefined}
                    onClick={() => onSelect(name)}
                    className={cn(
                      "flex min-h-8 w-full items-center justify-between gap-3 rounded-md text-left text-sm outline-none hover:text-primary focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
                      name === selected && "font-semibold text-primary",
                    )}
                  >
                    <span className="min-w-0 truncate">{localName}</span>
                    <span className="font-normal text-muted-foreground">{rowCount.toLocaleString("it-IT")}</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </nav>
    </>
  );
}

function groupTables(tables: readonly SQLiteTableSummary[]) {
  const namespaces = [...new Set(tables.map(({ namespace }) => namespace))];

  return namespaces.map((namespace) => ({
    namespace: namespace ?? "Condivise",
    tables: tables.filter((table) => table.namespace === namespace),
  }));
}
