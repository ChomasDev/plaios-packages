"use client";

import { memo, useCallback, useEffect, useId, useMemo, useState } from "react";
import {
  Button,
  ConfigurationEditor,
  Empty,
  Input,
  InstanceSummary,
  Label,
  MicrofrontendFrame,
  Notice,
  Segmented,
  Switch,
  cn,
  type MicrofrontendProps,
} from "@plaios/microfrontend";
import { NodeButtons, NodeDetails, TypeDot } from "./graph-controls.js";
import { GraphImagePanel } from "./graph-image-panel.js";
import { GraphExplorer } from "./graph-explorer.js";
import { GraphExplorer3D } from "./graph-explorer-3d.js";
import { searchableFor, typeName, type GraphData, type GraphEdgeDto, type GraphNodeDto } from "./graph-view-model.js";
import { bestMatch, neighborhood } from "./graph-focus.js";
import { MEMORY_GRAPH_OPENUI } from "./openui.js";

const RENDER_MODES = [
  { value: "3d", label: "3D" },
  { value: "2d", label: "2D" },
] as const;
const NO_TYPES: string[] = [];

export default function GraphMemoryMicrofrontend({ component, data, onSaveConfig }: MicrofrontendProps<GraphData>) {
  const [snapshot, setSnapshot] = useState(data);
  const [query, setQuery] = useState("");
  // Deep link from chat: #component/<instance>?node=<id> opens the explorer on that node.
  const [selectedId, setSelectedId] = useState<string | undefined>(() => new URLSearchParams(location.hash.split("?")[1] ?? "").get("node") ?? undefined);
  const [hiddenTypes, setHiddenTypes] = useState<string[]>(NO_TYPES);
  const [edgeMode, setEdgeMode] = useState<"context" | "all">("all");
  const edgeModeId = useId();
  const [renderMode, setRenderMode] = useState<"3d" | "2d">("3d");
  const [busy, setBusy] = useState<"refresh" | "remember" | "forget" | "clear">();
  const [error, setError] = useState<string>();
  const actions = data?.actions;
  const nodes = useMemo(() => snapshot?.nodes ?? [], [snapshot?.nodes]);
  const edges = useMemo(() => snapshot?.edges ?? [], [snapshot?.edges]);
  const selected = nodes.find((node) => node.id === selectedId);
  const Explorer = renderMode === "3d" ? GraphExplorer3D : GraphExplorer;
  const needle = query.trim().toLowerCase();
  const matches = needle
    ? nodes.filter((node) => !hiddenTypes.includes(node.type) && searchableFor(node).includes(needle))
    : [];

  useEffect(() => setSnapshot(data), [data]);

  /** Resolves to whether the operation succeeded. */
  async function run(name: NonNullable<typeof busy>, operation: () => Promise<GraphData>): Promise<boolean> {
    setBusy(name);
    setError(undefined);

    try {
      setSnapshot(await operation());

      return true;
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));

      return false;
    } finally {
      setBusy(undefined);
    }
  }

  function toggleType(type: string) {
    setHiddenTypes((current) => current.includes(type) ? current.filter((item) => item !== type) : [...current, type]);

    if (selected?.type === type) setSelectedId(undefined);
  }

  async function forget(id: string) {
    if (actions && await run("forget", () => actions.forget(id))) setSelectedId(undefined);
  }

  function clear() {
    if (!actions) return;

    if (!window.confirm("Cancellare tutti i ricordi e le immagini allegate? Non potrai recuperarli.")) return;

    void run("clear", actions.clear);
  }

  return (
    <MicrofrontendFrame
      component={component}
      title="Memoria"
      description="Quello che l’agente ricorda e come i ricordi si collegano tra loro."
    >
      <div className="space-y-10">
        {!snapshot ? <Notice>Attiva il componente per vedere la memoria.</Notice> : null}
        {snapshot && !snapshot.available ? (
          <Notice tone="warning">
            La memoria non sa a chi appartiene. Imposta la variabile <code className="font-mono text-[13px]">AGENT_OS_USER_ID</code> e ricarica i componenti.
          </Notice>
        ) : null}
        {error ? <Notice tone="error">Operazione non riuscita. {error}</Notice> : null}

        {snapshot && nodes.length ? (
          <section aria-label="Grafo della memoria" className="@container min-w-0 space-y-3">
            <div className="graph-toolbar flex flex-wrap items-center gap-x-4 gap-y-2">
              <Input
                type="search"
                aria-label="Cerca nella memoria"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Nome, argomento o data"
                className="flex-1 basis-60"
              />
              <Segmented label="Vista" value={renderMode} options={RENDER_MODES} onChange={(value) => setRenderMode(value)} />
              <span className="flex min-h-9 items-center gap-2.5">
                <Label htmlFor={edgeModeId}>Solo i collegamenti del nodo</Label>
                <Switch id={edgeModeId} checked={edgeMode === "context"} onChange={(checked) => setEdgeMode(checked ? "context" : "all")} />
              </span>
            </div>

            {needle ? (
              <div>
                <p role="status" className="text-sm text-muted-foreground">{matches.length ? `Trovati ${matches.length}` : "Nessun ricordo trovato"}</p>
                <NodeButtons nodes={matches} onSelect={setSelectedId} />
              </div>
            ) : null}

            <TypeFilter nodes={nodes} hidden={hiddenTypes} onToggle={toggleType} onReset={() => setHiddenTypes(NO_TYPES)} />

            <div className="@3xl:flex @3xl:gap-6">
              <div className="graph-stage min-w-0 flex-1 overflow-hidden rounded-2xl border">
                <Explorer
                  nodes={nodes}
                  edges={edges}
                  query={query}
                  hiddenTypes={hiddenTypes}
                  edgeMode={edgeMode}
                  selectedId={selectedId}
                  onSelect={setSelectedId}
                />
              </div>
              {selected ? (
                <NodeDetails
                  node={selected}
                  linked={linkedNodes(nodes, edges, selected.id)}
                  onSelect={setSelectedId}
                  onClose={() => setSelectedId(undefined)}
                  onForget={actions && !busy ? (id) => void forget(id) : undefined}
                >
                  {data?.queries && actions ? (
                    <GraphImagePanel
                      key={JSON.stringify([selected.userId, selected.id])}
                      nodeId={selected.id}
                      actions={actions}
                      queries={data.queries}
                    />
                  ) : null}
                </NodeDetails>
              ) : null}
            </div>
            <div className="flex items-center justify-between gap-4">
              <p className="text-sm text-muted-foreground">{summary(snapshot)}</p>
              <Button variant="outline" disabled={!actions || Boolean(busy)} onClick={() => actions && void run("refresh", actions.refresh)}>
                {busy === "refresh" ? "Aggiornamento…" : "Aggiorna"}
              </Button>
            </div>
          </section>
        ) : null}

        {snapshot?.available && !nodes.length ? (
          <Empty title="Ancora nessun ricordo">
            L’agente aggiunge qui le persone, i progetti e i fatti che incontra nelle conversazioni. Puoi anche scriverne uno tu.
          </Empty>
        ) : null}

        {actions ? (
          <RememberForm
            saving={busy === "remember"}
            disabled={Boolean(busy)}
            onSave={(content) => run("remember", () => actions.remember({ content }))}
          />
        ) : null}

        {actions && nodes.length ? (
          <section>
            <h2 className="text-[17px] leading-6 font-semibold tracking-[-0.015em]">Cancella la memoria</h2>
            <p className="mt-1 text-sm leading-6 text-muted-foreground">Elimina tutti i ricordi e le immagini allegate. Non si può annullare.</p>
            <Button variant="destructive" className="mt-4" disabled={Boolean(busy)} onClick={clear}>
              {busy === "clear" ? "Cancellazione…" : "Cancella tutto"}
            </Button>
          </section>
        ) : null}

        <ConfigurationEditor component={component} onSaveConfig={onSaveConfig} />
        <InstanceSummary component={component} />
      </div>
    </MicrofrontendFrame>
  );
}

interface TypeFilterProps {
  nodes: readonly GraphNodeDto[];
  hidden: readonly string[];
  onToggle(type: string): void;
  onReset(): void;
}

/** The legend of the graph: each type can be hidden and shown again. */
function TypeFilter({ nodes, hidden, onToggle, onReset }: TypeFilterProps) {
  const counts = new Map<string, number>();

  for (const { type } of nodes) counts.set(type, (counts.get(type) ?? 0) + 1);

  const types = [...counts].sort(([, left], [, right]) => right - left);

  return (
    <div role="group" aria-label="Tipi da mostrare" className="flex flex-wrap items-center gap-x-5 gap-y-1">
      {types.map(([type, count]) => {
        const shown = !hidden.includes(type);

        return (
          <button
            key={type}
            type="button"
            aria-pressed={shown}
            title={shown ? "Nascondi" : "Mostra"}
            onClick={() => onToggle(type)}
            className={cn(
              "flex min-h-8 items-center gap-2 rounded-md text-sm outline-none hover:text-primary focus-visible:outline-2 focus-visible:outline-ring",
              !shown && "text-muted-foreground line-through opacity-60",
            )}
          >
            <TypeDot type={type} />
            {typeName(type, count)}
            <span className="text-muted-foreground">{formatCount(count)}</span>
          </button>
        );
      })}
      {hidden.length ? <Button variant="ghost" size="sm" onClick={onReset}>Mostra tutti</Button> : null}
    </div>
  );
}

function RememberForm({ saving, disabled, onSave }: { saving: boolean; disabled: boolean; onSave(content: string): Promise<boolean> }) {
  const [content, setContent] = useState("");

  async function save() {
    if (content.trim() && await onSave(content)) setContent("");
  }

  return (
    <section>
      <h2 className="text-[17px] leading-6 font-semibold tracking-[-0.015em]">Aggiungi un ricordo</h2>
      <form
        className="mt-3 flex max-w-3xl flex-wrap gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <Input
          aria-label="Ricordo da aggiungere"
          value={content}
          onChange={(event) => setContent(event.target.value)}
          placeholder="Giulia preferisce i treni del mattino"
          className="flex-1 basis-60"
        />
        <Button type="submit" size="lg" disabled={disabled || !content.trim()}>{saving ? "Salvataggio…" : "Ricorda"}</Button>
      </form>
    </section>
  );
}

function linkedNodes(nodes: GraphNodeDto[], edges: GraphEdgeDto[], id: string): GraphNodeDto[] {
  return neighborhood(nodes, edges, id, 1, Infinity).nodes
    .filter((node) => node.id !== id)
    .sort((left, right) => right.weight - left.weight);
}

function summary({ nodes, edges, totalNodes, totalEdges, nodeLimit }: GraphData): string {
  if (nodes.length < totalNodes) {
    return `Vedi i ${formatCount(nodeLimit)} nodi più recenti su ${formatCount(totalNodes)} e ${formatCount(edges.length)} collegamenti su ${formatCount(totalEdges)}.`;
  }

  return `${countNodes(totalNodes)}, ${countLinks(totalEdges)}. Scegli un nodo per vedere cosa ricorda l’agente.`;
}

function countNodes(value: number): string {
  return `${formatCount(value)} ${value === 1 ? "nodo" : "nodi"}`;
}

function countLinks(value: number): string {
  if (!value) return "nessun collegamento";

  return `${formatCount(value)} ${value === 1 ? "collegamento" : "collegamenti"}`;
}

function formatCount(value: number): string {
  return value.toLocaleString("it-IT");
}

function openNode(instanceId: string, nodeId: string) {
  location.hash = `component/${encodeURIComponent(instanceId)}?node=${encodeURIComponent(nodeId)}`;
}

interface MemoryGraphArgs { focus: string; depth?: number }

/** OpenUI component for chat answers: the node for a person or topic with its linked memories, click to explore. */
const MemoryGraphPreview = memo(function MemoryGraphPreview({ component, data, args }: MicrofrontendProps<GraphData> & { args: MemoryGraphArgs }) {
  const nodes = data?.nodes ?? [];
  const edges = data?.edges ?? [];
  const [centerId, setCenterId] = useState<string>();
  const match = useMemo(() => bestMatch(nodes, args.focus), [nodes, args.focus]);
  const center = nodes.find((node) => node.id === (centerId ?? match?.id));
  const depth = Math.min(2, Math.max(1, Math.round(args.depth ?? 1)));
  const local = useMemo(() => neighborhood(nodes, edges, center?.id, depth), [nodes, edges, center?.id, depth]);
  const onSelect = useCallback((id?: string) => { if (id) setCenterId(id); }, []);

  if (!data) return <p className="py-4 text-sm text-muted-foreground">Carico la memoria…</p>;

  if (!center) return <p className="py-4 text-sm text-muted-foreground">Nessun ricordo su “{args.focus}”.</p>;

  const linked = local.nodes.filter((node) => node.id !== center.id).sort((left, right) => right.weight - left.weight);

  return (
    <div className="graph-preview-wide">
      <div className="graph-preview rise-in">
        <div className="graph-preview-canvas overflow-hidden rounded-2xl border">
          <GraphExplorer3D nodes={local.nodes} edges={local.edges} query="" hiddenTypes={NO_TYPES} edgeMode="all" selectedId={center.id} onSelect={onSelect} />
        </div>
        <div className="min-w-0">
          <h4 className="line-clamp-3 text-[17px] leading-6 font-semibold [overflow-wrap:anywhere]">{center.label}</h4>
          <p className="mt-1 mb-3 flex items-center gap-2 text-sm text-muted-foreground">
            <TypeDot type={center.type} />{typeName(center.type)}, {countLinks(linked.length)}
          </p>
          <NodeButtons nodes={linked} onSelect={setCenterId} />
          <Button variant="outline" size="sm" className="mt-3" onClick={() => openNode(component.instanceId, center.id)}>Apri nel grafo</Button>
        </div>
      </div>
    </div>
  );
});

/**
 * Borderless view for the PLAIOS canvas: the whole memory floating in the room, no frame or controls.
 * Click a node to name it; open the full explorer from there. Renders nothing while memory is empty.
 */
export function Scene({ component, data }: MicrofrontendProps<GraphData>) {
  const [selectedId, setSelectedId] = useState<string>();
  const nodes = data?.nodes ?? [];
  const edges = data?.edges ?? [];
  const selected = nodes.find((node) => node.id === selectedId);

  if (!nodes.length) return null;

  return (
    <div className="graph-scene">
      <GraphExplorer3D bare nodes={nodes} edges={edges} query="" hiddenTypes={NO_TYPES} edgeMode="all" selectedId={selectedId} onSelect={setSelectedId} />
      <div className="absolute inset-x-0 bottom-0 flex items-center justify-center gap-2 text-sm text-muted-foreground">
        {selected ? (
          <>
            <span className="min-w-0 truncate font-semibold text-foreground">{selected.label}</span>
            <Button variant="outline" size="sm" onClick={() => openNode(component.instanceId, selected.id)}>Apri</Button>
          </>
        ) : `Memoria: ${countNodes(nodes.length)}, ${countLinks(edges.length)}`}
      </div>
    </div>
  );
}

export const openui = [{ ...MEMORY_GRAPH_OPENUI, component: MemoryGraphPreview }];
