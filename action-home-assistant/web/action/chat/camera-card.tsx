import { useEffect, useState } from "react";
import { cn } from "@plaios/microfrontend";

import type { HomeAssistantEntity } from "../../../src/index.js";
import { relativeTime } from "./select.js";
import type { HomeAssistantData } from "./types.js";
import { useSnapshot } from "./use-snapshot.js";

interface CameraCardProps {
  entity: HomeAssistantEntity;
  snapshot: NonNullable<HomeAssistantData["queries"]>["snapshot"] | undefined;
  expanded: boolean;
  onToggle(): void;
}

/** One camera: the latest still, its name and how fresh it is. Click to enlarge. */
export function CameraCard({ entity, snapshot, expanded, onToggle }: CameraCardProps) {
  const frame = useSnapshot(entity.entityId, entity.available ? snapshot : undefined, expanded ? "full" : "card");
  const freshness = useTicker(frame.at);

  return (
    <li className={cn("min-w-0", expanded && "col-span-full")}>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={expanded}
        aria-label={`${entity.name}, ${expanded ? "riduci" : "ingrandisci"}`}
        className={cn(
          "relative block aspect-video w-full overflow-hidden rounded-2xl border outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
          expanded ? "cursor-zoom-out" : "cursor-zoom-in",
        )}
      >
        {frame.image ? (
          <img src={frame.image} alt="" className="absolute inset-0 size-full object-cover" draggable={false} />
        ) : (
          <span className="absolute inset-0 grid place-items-center p-4 text-sm text-muted-foreground">
            {cameraMessage(entity.available, frame.error)}
          </span>
        )}
      </button>
      <p className="mt-2 truncate text-[15px] font-semibold" title={entity.entityId}>{entity.name}</p>
      <p className="truncate text-sm text-muted-foreground">{[entity.area, freshness].filter(Boolean).join(", ")}</p>
    </li>
  );
}

function cameraMessage(available: boolean, error?: string): string {
  if (!available) return "Telecamera non raggiungibile";

  return error ? `Immagine non disponibile. ${error}` : "Carico l’immagine…";
}

/** "3 secondi fa" that keeps counting between snapshots. */
function useTicker(at?: string): string {
  const [, setTick] = useState(0);

  useEffect(() => {
    const timer = setInterval(() => setTick((value) => value + 1), 1000);

    return () => clearInterval(timer);
  }, []);

  return relativeTime(at);
}
