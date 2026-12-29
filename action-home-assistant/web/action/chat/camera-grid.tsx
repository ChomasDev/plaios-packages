import { useState } from "react";

import type { HomeAssistantEntity } from "../../../src/index.js";
import { CameraCard } from "./camera-card.js";
import type { HomeAssistantData } from "./types.js";

/** Cameras side by side; the one you click takes the whole width. */
export function CameraGrid({ cameras, data }: { cameras: readonly HomeAssistantEntity[]; data?: HomeAssistantData }) {
  const [expanded, setExpanded] = useState<string>();

  return (
    <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,15rem),1fr))] gap-x-5 gap-y-6">
      {cameras.map((entity) => (
        <CameraCard
          key={entity.entityId}
          entity={entity}
          snapshot={data?.queries?.snapshot}
          expanded={expanded === entity.entityId}
          onToggle={() => setExpanded(expanded === entity.entityId ? undefined : entity.entityId)}
        />
      ))}
    </ul>
  );
}
