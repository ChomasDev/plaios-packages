import { Button, Facts } from "@plaios/microfrontend";
import { useEffect, useRef, type ReactNode } from "react";

import { colorFor, typeName, type GraphNodeDto } from "./graph-view-model.js";

const LINKED_IN_VIEW = 8;
const dateTime = new Intl.DateTimeFormat("it-IT", { dateStyle: "medium", timeStyle: "short" });

const ICONS = {
  play: "M8 5.5v13l10-6.5z",
  pause: "M9 6v12M15 6v12",
  plus: "M6 12h12M12 6v12",
  minus: "M6 12h12",
  fit: "M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5",
  center: "M12 3v4M12 17v4M3 12h4M17 12h4M12 12h.01",
  arrange: "M20 11a8 8 0 0 0-14.5-3.5L4 9M4 4v5h5M4 13a8 8 0 0 0 14.5 3.5L20 15M20 20v-5h-5",
};

/** A button that floats over the graph. */
export function Control({ label, icon, onClick }: { label: string; icon: keyof typeof ICONS; onClick(): void }) {
  return (
    <Button variant="outline" size="icon" aria-label={label} title={label} className="bg-background" onClick={onClick}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d={ICONS[icon]} />
      </svg>
    </Button>
  );
}

export function TypeDot({ type }: { type: string }) {
  return <span aria-hidden="true" className="size-2.5 shrink-0 rounded-full" style={{ background: colorFor(type) }} />;
}

/** The names of some nodes, to move through the graph without aiming at a dot. */
export function NodeButtons({ nodes, onSelect }: { nodes: readonly GraphNodeDto[]; onSelect(id: string): void }) {
  const hidden = nodes.length - LINKED_IN_VIEW;

  return (
    <ul>
      {nodes.slice(0, LINKED_IN_VIEW).map((node) => (
        <li key={node.id}>
          <button
            type="button"
            title={node.label}
            onClick={() => onSelect(node.id)}
            className="flex min-h-8 w-full items-center gap-2.5 rounded-md text-left text-sm outline-none hover:text-primary focus-visible:outline-2 focus-visible:outline-ring"
          >
            <TypeDot type={node.type} />
            <span className="min-w-0 truncate">{node.label}</span>
          </button>
        </li>
      ))}
      {hidden > 0 ? <li className="py-1 text-sm text-muted-foreground">e altri {hidden}</li> : null}
    </ul>
  );
}

interface NodeDetailsProps {
  node: GraphNodeDto;
  linked: readonly GraphNodeDto[];
  children?: ReactNode;
  onSelect(id: string): void;
  onClose(): void;
  onForget?(id: string): void;
}

/** What is known about one node: beside a wide graph, below a narrow one. */
export function NodeDetails({ node, linked, children, onSelect, onClose, onForget }: NodeDetailsProps) {
  const panel = useRef<HTMLElement>(null);

  useEffect(() => {
    panel.current?.scrollIntoView({ block: "nearest" });
  }, [node.id]);

  return (
    <aside
      ref={panel}
      aria-label="Nodo scelto"
      className="graph-inspector space-y-5 pt-5 @3xl:w-72 @3xl:shrink-0 @3xl:overflow-y-auto @3xl:px-1 @3xl:pt-1"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-[17px] leading-6 font-semibold tracking-[-0.015em] [overflow-wrap:anywhere]">{node.label}</h2>
          <p className="mt-1 flex items-center gap-2 text-sm text-muted-foreground"><TypeDot type={node.type} />{typeName(node.type)}</p>
        </div>
        <Button variant="ghost" size="icon" aria-label="Chiudi" className="-mt-1.5" onClick={onClose}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            <path d="m6 6 12 12M18 6 6 18" />
          </svg>
        </Button>
      </div>

      {linked.length ? (
        <section>
          <h3 className="pb-1 text-sm font-medium text-muted-foreground">Collegamenti</h3>
          <NodeButtons nodes={linked} onSelect={onSelect} />
        </section>
      ) : null}

      <Facts
        items={[
          { label: "Aggiunto", value: formatDate(node.addedMemoryDate ?? node.createdAt) },
          ...(node.factDate ? [{ label: "Data del fatto", value: formatDate(node.factDate) }] : []),
        ]}
      />

      {children}

      <details>
        <summary className="w-fit rounded-md text-sm font-medium text-muted-foreground hover:text-foreground">Dettagli tecnici</summary>
        <Facts
          className="mt-3"
          items={[
            { label: "ID", value: <code className="font-mono text-[13px] font-normal">{node.id}</code> },
            { label: "Genere", value: node.kind ?? "Nessuno" },
            { label: "Peso", value: node.weight.toLocaleString("it-IT", { maximumFractionDigits: 3 }) },
            { label: "Conversazione", value: node.sessionId ?? "Tutte" },
            { label: "Utente", value: node.userId ?? "Tutti" },
          ]}
        />
      </details>

      {onForget ? (
        <Button
          variant="destructive"
          onClick={() => {
            if (window.confirm(`Dimenticare “${node.label}”? Spariscono anche i suoi passaggi e le immagini allegate.`)) onForget(node.id);
          }}
        >
          Dimentica
        </Button>
      ) : null}
    </aside>
  );
}

function formatDate(value?: string): string {
  if (!value) return "Data sconosciuta";

  const date = new Date(value);

  return Number.isNaN(date.getTime()) ? value : dateTime.format(date);
}
