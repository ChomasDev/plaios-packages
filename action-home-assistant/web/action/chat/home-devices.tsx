import { memo } from "react";
import type { MicrofrontendProps } from "@plaios/microfrontend";

import { DeviceList } from "./device-list.js";
import { ChatNote } from "./home-cameras.js";
import { selectEntities } from "./select.js";
import type { EntityArgs, HomeAssistantData } from "./types.js";

/** OpenUI component: the devices the user asked about, each with its own control. */
export const HomeDevices = memo(function HomeDevices({ data, args }: MicrofrontendProps<HomeAssistantData> & { args: EntityArgs }) {
  if (!data) return <ChatNote>Carico i dispositivi…</ChatNote>;

  const devices = selectEntities(data.entities, args, (domain) => domain !== "camera");

  if (!devices.length) {
    return <ChatNote>{data.connected ? "Nessun dispositivo corrisponde." : "Home Assistant non risponde."}</ChatNote>;
  }

  return <DeviceList devices={devices} control={data.actions?.control} showArea />;
});
