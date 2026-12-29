"use client";

import { useEffect, useRef, useState } from "react";
import forceAtlas2Module from "graphology-layout-forceatlas2";
import FA2LayoutModule from "graphology-layout-forceatlas2/worker.js";
import Sigma from "sigma";
import { prefersCalm, useGraphColors } from "./graph-colors.js";
import { Control } from "./graph-controls.js";
import {
  buildGraph,
  type GraphEdgeDto,
  type GraphNodeDto,
  type MemoryEdgeAttributes,
  type MemoryNodeAttributes,
} from "./graph-view-model.js";
import { installNodeDragging, type ForceLayout } from "./graph-dragging.js";

const CALM_ITERATIONS = 200;
const LAYOUT_SETTINGS = {
  barnesHutOptimize: true,
  adjustSizes: true,
  edgeWeightInfluence: 0.2,
  gravity: 1.8,
  linLogMode: true,
  scalingRatio: 18,
  slowDown: 7,
  strongGravityMode: true,
};

export function GraphExplorer({
  nodes,
  edges,
  query,
  hiddenTypes,
  edgeMode,
  selectedId,
  onSelect,
}: {
  nodes: GraphNodeDto[];
  edges: GraphEdgeDto[];
  query: string;
  hiddenTypes: string[];
  edgeMode: "context" | "all";
  selectedId?: string;
  onSelect: (id?: string) => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const rendererRef = useRef<Sigma<
    MemoryNodeAttributes,
    MemoryEdgeAttributes
  > | null>(null);
  const layoutRef = useRef<(ForceLayout & { kill(): void }) | null>(null);
  const [running, setRunning] = useState(true);
  const [hoveredId, setHoveredId] = useState<string>();
  const colors = useGraphColors();

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const graph = buildGraph(nodes, edges);
    const calm = prefersCalm();

    if (calm) arrangeAtOnce(graph);

    const renderer = new Sigma(graph, container, {
      allowInvalidContainer: true,
      defaultDrawNodeHover: (context, data, { labelFont, labelSize, labelWeight }) => {
        if (!data.label) return;

        const left = data.x + data.size + 2;
        context.font = `${labelWeight} ${labelSize}px ${labelFont}`;
        context.fillStyle = colors.background;
        context.beginPath();
        context.roundRect(left, data.y - labelSize, context.measureText(data.label).width + 12, labelSize * 2, labelSize);
        context.fill();
        context.fillStyle = colors.text;
        context.fillText(data.label, left + 6, data.y + labelSize / 3);
      },
      defaultEdgeColor: colors.link,
      hideEdgesOnMove: true,
      labelColor: { color: colors.text },
      labelDensity: 0.16,
      labelFont: getComputedStyle(container).fontFamily,
      labelRenderedSizeThreshold: 6,
      labelSize: 13,
      renderEdgeLabels: false,
      stagePadding: Math.min(64, container.clientWidth / 6),
      zIndex: true,
    });
    const FA2Layout = FA2LayoutModule as unknown as ForceLayoutConstructor;
    const layout = new FA2Layout(graph, { settings: LAYOUT_SETTINGS });
    renderer.on("clickNode", ({ node }) => onSelect(node));
    renderer.on("clickStage", () => onSelect());
    renderer.on("enterNode", ({ node }) => {
      setHoveredId(node);
      container.style.cursor = "pointer";
    });
    renderer.on("leaveNode", () => {
      setHoveredId(undefined);
      container.style.cursor = "default";
    });
    installNodeDragging(renderer, graph, layout, () => setRunning(true));
    rendererRef.current = renderer;
    layoutRef.current = layout;

    if (!calm) layout.start();

    setRunning(!calm);

    // Sigma follows the window only. The page can also resize the graph on its own.
    const observer = new ResizeObserver(() => renderer.resize().scheduleRefresh());
    observer.observe(container);

    return () => {
      observer.disconnect();
      layout.kill();
      renderer.kill();
      rendererRef.current = null;
      layoutRef.current = null;
    };
  }, [colors, edges, nodes, onSelect]);

  useEffect(() => {
    const renderer = rendererRef.current;
    if (!renderer) return;
    const normalized = query.trim().toLowerCase();
    const graph = renderer.getGraph();
    const disabled = new Set(hiddenTypes);
    const matches = new Set(
      graph.filterNodes((_, data) =>
        !disabled.has(data.nodeType) && data.searchable.includes(normalized),
      ),
    );
    // Without a search the renderer picks the labels by itself, so they do not cover each other.
    const labelMatches = new Set(
      (normalized ? [...matches] : [])
        .sort((left, right) => {
          const leftHasLabel = graph.getNodeAttribute(left, "label") ? 1 : 0;
          const rightHasLabel = graph.getNodeAttribute(right, "label") ? 1 : 0;
          return rightHasLabel - leftHasLabel;
        })
        .slice(0, 6),
    );
    const visible = new Set(matches);
    if (normalized) {
      for (const node of matches) {
        graph.forEachNeighbor(node, (neighbor) => visible.add(neighbor));
      }
    }
    renderer.setSetting("nodeReducer", (node, data) => ({
      ...data,
      color: node === selectedId ? colors.accent : data.color,
      hidden: disabled.has(data.nodeType) || Boolean(normalized && !visible.has(node)),
      highlighted: labelMatches.has(node) || node === selectedId || node === hoveredId,
      label:
        labelMatches.has(node) || node === selectedId || node === hoveredId
          ? data.fullLabel
          : data.label,
      size: node === selectedId ? data.size * 1.7 : node === hoveredId ? data.size * 1.3 : data.size,
      zIndex: node === selectedId || node === hoveredId ? 2 : 1,
    }));
    renderer.setSetting("edgeReducer", (edge, data) => {
      const [source, target] = graph.extremities(edge);
      const sourceData = graph.getNodeAttributes(source);
      const targetData = graph.getNodeAttributes(target);
      const filtered = disabled.has(sourceData.nodeType) || disabled.has(targetData.nodeType);
      const outsideSearch = normalized && (!visible.has(source) || !visible.has(target));
      const focus = selectedId ?? hoveredId;
      const outsideContext = edgeMode === "context" && (!focus || (source !== focus && target !== focus));
      const emphasized = Boolean(focus && (source === focus || target === focus));
      return {
        ...data,
        hidden: filtered || Boolean(outsideSearch) || outsideContext,
        color: emphasized ? colors.accent : data.color,
        size: emphasized ? Math.max(1, data.size * 1.8) : data.size,
        zIndex: emphasized ? 2 : 0,
      };
    });
    renderer.refresh();
    if (normalized && matches.size > 0 && matches.size <= 12) {
      const positions = [...matches]
        .map((node) => renderer.getNodeDisplayData(node))
        .filter((item) => item !== undefined);
      const x =
        positions.reduce((sum, item) => sum + item.x, 0) / positions.length;
      const y =
        positions.reduce((sum, item) => sum + item.y, 0) / positions.length;
      void renderer
        .getCamera()
        .animate(
          { x, y, ratio: matches.size === 1 ? 0.18 : 0.35 },
          { duration: prefersCalm() ? 0 : 350 },
        );
    }
  }, [colors, edgeMode, edges, hiddenTypes, hoveredId, nodes, query, selectedId]);

  function toggleLayout() {
    const layout = layoutRef.current;
    if (!layout) return;
    if (layout.isRunning()) layout.stop();
    else layout.start();
    setRunning(layout.isRunning());
  }

  function zoom(factor: number) {
    rendererRef.current?.getCamera().animatedZoom({ duration: prefersCalm() ? 0 : 220, factor });
  }

  return (
    <div className="graph-explorer relative size-full">
      <div ref={containerRef} className="graph-container size-full" />
      <div className="absolute bottom-3 left-3 z-10 flex gap-1.5">
        <Control label={running ? "Ferma il movimento" : "Riprendi il movimento"} icon={running ? "pause" : "play"} onClick={toggleLayout} />
        <Control label="Ingrandisci" icon="plus" onClick={() => zoom(1.35)} />
        <Control label="Riduci" icon="minus" onClick={() => zoom(0.75)} />
        <Control
          label="Mostra tutto il grafo"
          icon="fit"
          onClick={() => rendererRef.current?.getCamera().animatedReset({ duration: prefersCalm() ? 0 : 350 })}
        />
      </div>
    </div>
  );
}

/** The finished layout in one step, for people who asked for less motion. */
function arrangeAtOnce(graph: ReturnType<typeof buildGraph>) {
  const forceAtlas2 = forceAtlas2Module as unknown as {
    assign(target: typeof graph, options: { iterations: number; settings: typeof LAYOUT_SETTINGS }): void;
  };

  forceAtlas2.assign(graph, { iterations: CALM_ITERATIONS, settings: LAYOUT_SETTINGS });
}

type ForceLayoutConstructor = new (
  graph: ReturnType<typeof buildGraph>,
  options: { settings: Record<string, boolean | number> },
) => ForceLayout & { kill(): void };
