import type { HomeAssistantEntity } from "../../../src/index.js";

/** Kinds of device in the order the page lists them. */
export const DOMAIN_LABELS: Record<string, string> = {
  scene: "Scene",
  light: "Luci",
  switch: "Interruttori",
  climate: "Clima",
  cover: "Tapparelle e tende",
  lock: "Serrature",
  media_player: "TV e audio",
  fan: "Ventilatori",
  script: "Script",
  input_boolean: "Opzioni",
  binary_sensor: "Rilevatori",
  sensor: "Sensori",
  camera: "Telecamere",
};

export const HVAC_LABELS: Record<string, string> = {
  off: "Spento",
  heat: "Riscaldamento",
  cool: "Raffrescamento",
  heat_cool: "Automatico",
  auto: "Programma",
  dry: "Deumidificazione",
  fan_only: "Ventilazione",
};

const STATE_LABELS: Record<string, string> = {
  on: "Acceso",
  off: "Spento",
  open: "Aperta",
  opening: "In apertura",
  closed: "Chiusa",
  closing: "In chiusura",
  locked: "Chiusa a chiave",
  locking: "In chiusura",
  unlocked: "Aperta",
  unlocking: "In apertura",
  jammed: "Bloccata",
  playing: "In riproduzione",
  paused: "In pausa",
  idle: "Inattivo",
  standby: "In attesa",
  buffering: "In caricamento",
  unknown: "Stato sconosciuto",
};

const OPENINGS = new Set(["door", "window", "opening", "garage_door"]);
const PRESENCE = new Set(["motion", "occupancy", "presence", "moving"]);
const SELF_EVIDENT = new Set(["light", "switch", "fan", "input_boolean", "scene", "script", "sensor", "binary_sensor"]);

export function stateLabel(state: string): string {
  return STATE_LABELS[state] ?? state;
}

/** What the row's own control does not already say. */
export function caption(entity: HomeAssistantEntity): string {
  if (!entity.available) return "Non raggiungibile";

  if (SELF_EVIDENT.has(entity.domain)) return "";

  if (entity.domain === "media_player") {
    const media = [entity.mediaTitle, entity.mediaArtist].filter(Boolean).join(", ");

    return media || (["on", "off"].includes(entity.state) ? "" : stateLabel(entity.state));
  }

  if (entity.domain === "climate") {
    const mode = HVAC_LABELS[entity.state] ?? entity.state;

    return entity.currentTemperature === undefined ? mode : `Ora ${degrees(entity.currentTemperature)}, ${mode.toLowerCase()}`;
  }

  return stateLabel(entity.state);
}

/** A sensor's state as a person would say it: a rounded number with its unit, or open/closed, detected/clear. */
export function reading(entity: HomeAssistantEntity): string {
  if (!entity.available) return "—";

  if (entity.domain === "binary_sensor") return binaryReading(entity);

  const value = Number(entity.state);

  if (entity.state.trim() === "" || Number.isNaN(value)) return stateLabel(entity.state);

  const rounded = value.toLocaleString("it-IT", { maximumFractionDigits: Math.abs(value) >= 100 ? 0 : 1 });

  return entity.unit ? `${rounded} ${entity.unit}` : rounded;
}

export function degrees(value: number): string {
  return `${value.toLocaleString("it-IT", { maximumFractionDigits: 1 })}°`;
}

function binaryReading(entity: HomeAssistantEntity): string {
  const on = entity.state === "on";

  if (OPENINGS.has(entity.deviceClass ?? "")) return on ? "Aperto" : "Chiuso";

  if (PRESENCE.has(entity.deviceClass ?? "")) return on ? "Presenza" : "Nessuno";

  return on ? "Attivo" : "Inattivo";
}
