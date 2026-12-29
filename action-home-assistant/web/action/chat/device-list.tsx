import { Button } from "@plaios/microfrontend";
import { useState } from "react";

import type { HomeAssistantEntity } from "../../../src/index.js";
import { DeviceTile } from "./device-tile.js";
import type { HomeAssistantData } from "./types.js";

const PAGE = 12;

interface DeviceListProps {
  devices: readonly HomeAssistantEntity[];
  control?: HomeAssistantData["actions"]["control"];
  showArea?: boolean;
}

/** One row per device, a dozen at a time. */
export function DeviceList({ devices, control, showArea }: DeviceListProps) {
  const [limit, setLimit] = useState(PAGE);
  const hidden = devices.length - limit;

  return (
    <div>
      <ul className="divide-y">
        {devices.slice(0, limit).map((entity) => (
          <DeviceTile key={entity.entityId} entity={entity} control={control} showArea={showArea} />
        ))}
      </ul>
      {hidden > 0 ? (
        <Button variant="ghost" size="sm" className="mt-1 -ml-3" onClick={() => setLimit(limit + PAGE)}>
          {hidden === 1 ? "Mostra l’ultimo" : `Mostra altri ${Math.min(hidden, PAGE)}`}
        </Button>
      ) : null}
    </div>
  );
}
