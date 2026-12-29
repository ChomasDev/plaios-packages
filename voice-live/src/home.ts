import type { CapabilityResult } from "@plaios/core/domain";

type Action = "get_states" | "turn_on" | "turn_off" | "activate" | "set_brightness";

interface Entity {
  entityId: string;
  name: string;
  area?: string;
  state: string;
  brightness?: number;
}

interface Request {
  action: Action | "scenes";
  target: string;
  plural?: boolean;
  value?: number;
}

interface Input {
  action: Action;
  entityId: string | null;
  option: null;
  value: number | null;
}

type Execute = (input: Input) => Promise<CapabilityResult>;

function words(text: string): string {
  return text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "")
    .replace(/%/g, " per cento ").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

function room(text: string): string {
  return text.replace(/^(?:in|di|del|della|dell|nel|nella|nell|dello|nello) /, "");
}

/** Only complete requests qualify. Exceptions and compound commands won't match an exact room or scene. */
function parse(text: string): Request | undefined {
  const phrase = words(text)
    .replace(/^(?:ok |allora |senti |ehi |per favore )+/, "")
    .replace(/^(?:mi )?(?:(?:puoi|potresti|riesci a|riusciresti a|vorrei|faresti la cortesia di) )?(?:mi )?/, "")
    .replace(/ (?:per favore|grazie|per piacere|(?:che |perche |io )?vado (?:a letto|nel letto|a dormire))$/, "")
    .replace(/^(?:fammi|fai|fare|faresti) un po di luce\b/, "accendi le luci");

  const query = phrase.replace(/^(?:(?:sai )?(?:dimmi|dirmi|dire)|controlla|controllare|verifica) /, "");
  const list = /^(?:che|quali) (?:altre )?scene (?:ci sono|ho|abbiamo|sono disponibili)(?: (.+))?$/.exec(query);

  if (list) return { action: "scenes", target: room(list[1] ?? "") };

  const scene = /^(?:attiva(?:re)?|(?:ri)?mett(?:i|ere)|avvia(?:re)?|passa(?:re)?) (?:(?:la|alla) )?scena (.+)$/.exec(phrase);

  if (scene) return { action: "activate", target: scene[1] };

  const status = query
    .replace(/^(?:qual e )?(?:lo )?stato (?:attuale )?(?:delle|della) /, "")
    .replace(/^(?:come |ci )?(?:sono|e) (?:(?:accese|spente|accesa|spenta) )?/, "")
    .replace(/ (?:sono (?:accese|spente)|e (?:accesa|spenta))$/, "")
    .match(/^(?:(?:le|la) )?(?:luci|luce|lampade|lampada) (.+)$/);

  if (status) return { action: "get_states", target: room(status[1]) };

  const command = /^(\w+) (?:tutte )?(?:le |la )?(luci|luce|lampade|lampada)(?: (.+?))?(?: (?:al|a) (\d{1,3}) per cento)?$/.exec(phrase);
  if (!command) return;

  const [, verb, noun, location, percent] = command;
  const target = room(location ?? "");
  const plural = noun === "luci" || noun === "lampade";
  const on = /^(?:ri)?accend(?:i|imi|ere|eresti)$/.test(verb);

  if (percent) {
    if (Number(percent) > 100 || !(on || /^(?:metti|mettere|porta|portare|imposta|impostare)$/.test(verb))) return;

    return { action: "set_brightness", target, plural, value: Number(percent) };
  }

  if (on) return { action: "turn_on", target, plural };

  if (/^(?:spegn|speng)(?:i|imi|ere|eresti)$/.test(verb)) return { action: "turn_off", target, plural };
}

function groupName(light: Entity): string {
  const match = /^(?:luci|lampade|lights) (.+)$/.exec(words(light.name));
  return match ? room(match[1]) : "";
}

function lightsIn(lights: Entity[], target: string): Entity[] {
  const area = lights.filter((e) => words(e.area ?? "") === target);
  const groups = area.filter(groupName);

  // The group also exposes its bulbs and often their individual LED segments.
  if (groups.length) return groups;

  if (area.length) {
    const ids = new Set(area.map((e) => e.entityId));
    return area.filter((e) => {
      const parent = e.entityId.replace(/_segment_\d+$/, "");
      return parent === e.entityId || !ids.has(parent);
    });
  }

  return lights.filter((e) => groupName(e) === target || words(e.name).replace(/^(?:luce|lampada) /, "") === target);
}

function listScenes(scenes: Entity[], lights: Entity[], target: string, context: string): string | undefined {
  const previous = context.split("\n").reverse().find((line) => line.startsWith("user: "));
  const last = previous && parse(previous.slice(6));
  const recent = last && last.action === "activate" ? scenes.find((e) => words(e.name) === last.target) : undefined;

  // Some scenes only carry the room in their entity ID. Use context for this read, never to select a write.
  const alias = recent && lights.map(groupName).find((name) => name && words(recent.entityId.slice(6)).startsWith(name + " "));
  const location = target || recent?.area || alias || (last && last.action !== "activate" && last.target);
  const rooms = new Set<string>();

  if (location) {
    rooms.add(words(location));

    for (const light of lightsIn(lights, words(location))) {
      if (light.area) rooms.add(words(light.area));
      if (groupName(light)) rooms.add(groupName(light));
    }
  }

  const matches = scenes.filter((e) => e !== recent && e.state !== "unavailable" && (
    !rooms.size || rooms.has(words(e.area ?? "")) || [...rooms].some((name) => words(e.entityId.slice(6)).startsWith(name + " "))
  ));

  if (matches.length) return `Scene disponibili: ${matches.map((e) => e.name).join(", ")}.`;
}

function describe(light: Entity): string {
  const plural = groupName(light);
  const label = light.name.trim();

  if (light.state === "off") return `${label} ${plural ? "spente" : "spenta"}`;

  if (light.state !== "on") return `${label}, stato non disponibile`;

  const brightness = light.brightness == null ? "" : ` al ${light.brightness}%`;

  return `${label} ${plural ? "accese" : "accesa"}${brightness}`;
}

function data(result: CapabilityResult) {
  if (!result.success) return;

  const value = result.data as { entities?: Entity[]; service?: string };
  if (!Array.isArray(value?.entities)) return;

  const ids = new Set<string>();
  for (const entity of value.entities) {
    if (!entity || typeof entity.entityId !== "string" || ids.has(entity.entityId) ||
        typeof entity.name !== "string" || typeof entity.state !== "string" ||
        (entity.area != null && typeof entity.area !== "string")) return;

    ids.add(entity.entityId);
  }

  return { entities: value.entities, service: value.service };
}

/** Use the same registered capability as System 2. Never retry a write through the model. */
export async function quickHome(text: string, context: string, execute: Execute): Promise<string | undefined> {
  const request = parse(text);
  if (!request) return;

  const { action, target, value } = request;

  if (!target && action !== "scenes") return "Chiedi in quale stanza. Nessun comando inviato.";

  const snapshot = data(await execute({
    action: "get_states",
    entityId: null,
    option: null,
    value: null,
  }));
  if (!snapshot) return "Home Assistant non ha restituito lo stato. Nessun comando inviato.";

  const scenes = snapshot.entities.filter((e) => /^scene\.[a-z0-9_]+$/.test(e.entityId));
  const lights = snapshot.entities.filter((e) => /^light\.[a-z0-9_]+$/.test(e.entityId));

  if (action === "scenes") {
    const previous = !target && /\baltre\b/i.test(text) ? context : "";

    return listScenes(scenes, lights, target, previous);
  }

  const matches = action === "activate" ? scenes.filter((e) => words(e.name) === target) : lightsIn(lights, target);
  if (!matches.length) return;

  if (action === "get_states") return matches.map(describe).join(". ");

  if (matches.length > 1 && (!request.plural || matches.some((e) => groupName(e) || words(e.area ?? "") !== target))) {
    return "Ci sono più corrispondenze. Chiedi quale usare prima di agire.";
  }

  const results: string[] = [];

  for (const { name, entityId, state } of matches) {
    if (state === "unavailable") {
      results.push(`${name} non è disponibile`);
      continue;
    }

    const command = { action, entityId, value: value ?? null, option: null } as const;
    const result = await execute(command);
    results.push(confirmation(command, name, result));

    if (!result.success && result.error.code.startsWith("APPROVAL_")) break;
  }

  return results.join(". ") + ".";
}

function confirmation(command: Input, name: string, result: CapabilityResult): string {
  const snapshot = data(result);
  const updated = snapshot?.entities.find((entity) => entity.entityId === command.entityId);
  if (!updated) return `Nessuna conferma per ${name}`;

  if (command.action === "activate") {
    return snapshot?.service === "scene.turn_on"
      ? `Scena ${name} attivata`
      : `Attivazione di ${name} non confermata`;
  }

  const expected = command.action === "turn_off" || command.value === 0 ? "off" : "on";
  const wrongLevel = command.action === "set_brightness" && command.value !== 0 &&
    updated.brightness !== command.value;

  if (updated.state !== expected || wrongLevel) {
    return `Comando inviato a ${name}, cambio di stato non confermato`;
  }

  return describe(updated);
}
