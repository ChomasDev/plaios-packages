/** Shared by the browser and the host. The apps are titles only: the browser alone knows how to open them. */
export const WINDOW_TOOL = "plaios_window";

export interface WindowRequest {
  action: "open" | "close";
  app: string;
  /** Narrows what the app shows, for example one camera. */
  about?: string;
}

const MAX_APPS = 200;
const MAX_TITLE = 120;

/** The list comes from the browser and ends up in a prompt, so only plain short titles pass. */
export function windowApps(value: unknown): string[] {
  if (value === undefined || value === null) return [];

  const isValid = Array.isArray(value) && value.length <= MAX_APPS
    && value.every((title) => typeof title === "string" && title.trim() && title.length <= MAX_TITLE && !/\p{C}/u.test(title));
  if (!isValid) throw new Error("Invalid list of apps");

  return [...new Set<string>(value)];
}

export function windowTool(apps: readonly string[]) {
  return {
    name: WINDOW_TOOL,
    description: "Open or close one of the owner's PLAIOS apps in a window on the screen in front of them. Use it when they ask to see or open something, or when seeing it clearly helps the answer. It only shows the app: it never changes data.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["action", "app", "about"],
      properties: {
        action: { type: "string", enum: ["open", "close"] },
        app: { type: "string", enum: apps },
        about: { type: "string", description: "Which camera or place to show, only for cameras. Otherwise empty." },
      },
    },
  };
}

export function windowRequest(value: unknown, apps: readonly string[]): WindowRequest | undefined {
  if (!value || typeof value !== "object") return;

  const { action, app, about } = value as Record<string, unknown>;
  if ((action !== "open" && action !== "close") || typeof app !== "string" || !apps.includes(app)) return;

  return { action, app, ...(typeof about === "string" && about.trim() ? { about: about.trim().slice(0, MAX_TITLE) } : {}) };
}

function normalize(text: string): string {
  return text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

/** "Apri le automazioni" needs no model: the whole request must be a verb and the title of one app. */
export function quickWindow(text: string, apps: readonly string[]): WindowRequest | undefined {
  const request = /^(apri(?:mi)?|mostra(?:mi)?|fammi vedere|chiudi) (?:(?:la|le|lo|l|il|i|gli) )?(.+?)(?: per favore)?$/
    .exec(normalize(text).replace(/^(?:ehi |ok )?plaios /, ""));
  if (!request) return;

  const matches = apps.filter((title) => normalize(title) === request[2]);
  return matches.length === 1 ? { action: request[1] === "chiudi" ? "close" : "open", app: matches[0]! } : undefined;
}
