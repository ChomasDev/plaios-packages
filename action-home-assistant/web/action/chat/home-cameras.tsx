import { memo } from "react";
import type { MicrofrontendProps } from "@plaios/microfrontend";

import { CameraGrid } from "./camera-grid.js";
import { selectEntities } from "./select.js";
import type { EntityArgs, HomeAssistantData } from "./types.js";

/** OpenUI component: the cameras the user asked for. */
export const HomeCameras = memo(function HomeCameras({ data, args }: MicrofrontendProps<HomeAssistantData> & { args: EntityArgs }) {
  if (!data) return <ChatNote>Carico le telecamere…</ChatNote>;

  const cameras = selectEntities(data.entities, args, (domain) => domain === "camera");

  if (!cameras.length) {
    return <ChatNote>{data.connected ? "Nessuna telecamera corrisponde." : "Home Assistant non risponde."}</ChatNote>;
  }

  return <CameraGrid cameras={cameras} data={data} />;
});

export function ChatNote({ children }: { children: string }) {
  return <p className="py-2 text-sm text-muted-foreground">{children}</p>;
}
