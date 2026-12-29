import { cn } from "@plaios/microfrontend";

import type { HomeAssistantEntity } from "../../../src/index.js";
import { DeviceControl, DeviceDetail } from "./device-controls.js";
import { caption } from "./readings.js";
import type { HomeAssistantData } from "./types.js";
import { useControl } from "./use-control.js";

interface DeviceTileProps {
  entity: HomeAssistantEntity;
  control?: HomeAssistantData["actions"]["control"];
  showArea?: boolean;
}

export function DeviceTile({ entity, control: controlFn, showArea }: DeviceTileProps) {
  const control = useControl(entity, controlFn);
  // Everything below renders the optimistic view, so a toggle never flickers back while Home Assistant catches up.
  const shown = control.view;
  const note = [showArea && shown.area, caption(shown)].filter(Boolean).join(", ");

  return (
    <li className="py-3">
      <div className="flex min-h-9 items-center justify-between gap-4">
        <div className={cn("min-w-0", !entity.available && "text-muted-foreground")}>
          <p className="text-[15px] leading-5 font-medium [overflow-wrap:anywhere]" title={entity.entityId}>{entity.name}</p>
          {note ? <p className="mt-0.5 text-sm leading-5 text-muted-foreground">{note}</p> : null}
        </div>
        <DeviceControl entity={shown} control={control} />
      </div>
      {control.error ? <p role="alert" className="mt-1 text-sm text-destructive">Comando non riuscito. {control.error}</p> : null}
      <DeviceDetail entity={shown} control={control} />
    </li>
  );
}
