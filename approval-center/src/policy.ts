import { isProxy } from "node:util/types";
import type { ApprovalRequest } from "@plaios/core/domain";

const protectedFamilies = new Set(["ssh", "cli", "desktop", "t3code", "home-assistant", "whatsapp"]);

// Only these exact dispatch branches perform a read. Free text and arbitrary tools stay gated.
const reads = new Map([
  ["ssh.control", ["list", "status"]],
  ["desktop.control_mac", ["screen"]],
  ["t3code.control", ["list_projects", "list_threads", "read_thread"]],
  ["home-assistant.control", ["get_states"]],
]);

export function parseIds(value: string | readonly string[] = []): Set<string> {
  const ids = typeof value === "string" ? value.split(",") : value;

  if (!Array.isArray(ids) || ids.some((id) => typeof id !== "string" || /\s/.test(id.trim()))) {
    throw new Error("protectedCapabilityIds must contain comma-separated capability IDs.");
  }

  return new Set(ids.map((id) => id.trim()).filter(Boolean));
}

export function needsApproval(request: ApprovalRequest, additional: ReadonlySet<string>): boolean {
  const { manifest, input } = request;
  const { id } = manifest;

  if (manifest.execution?.requiresApproval || additional.has(id)) return true;

  if (id === "home-assistant.jev") {
    return !Object.hasOwn(request, "verifiedRead") || request.verifiedRead !== true;
  }

  if (id === "gods-eye-view.open") return true;

  if (!protectedFamilies.has(id.split(".", 1)[0]!)) return false;

  // The capability itself knows these exact arguments. The host asks it, never the model.
  if (request.subject?.readOnly === true) return false;

  const action = actionOf(input);

  return !action || !reads.get(id)?.includes(action);
}

function actionOf(input: unknown): string | undefined {
  if (!input || typeof input !== "object" || isProxy(input) || Array.isArray(input)) return;

  const action = Object.getOwnPropertyDescriptor(input, "action")?.value;

  return typeof action === "string" ? action : undefined;
}

// Only recognized operations can appear in the preview. Never echo arbitrary keys or values.
const operations = new Map([
  ["ssh.control", [
    "list", "status", "exec", "open_app", "open_url", "quit_app", "notify", "lock",
    "sleep_display", "wake_display", "set_volume", "speak", "screenshot", "osascript",
  ]],
  ["desktop.control_mac", ["shell", "applescript", "open", "screen", "click", "type"]],
  ["t3code.control", [
    "list_projects", "open_project", "launch_agent", "send_message", "read_thread",
    "list_threads", "clone_repo", "call_tool",
  ]],
  ["home-assistant.control", [
    "get_states", "turn_on", "turn_off", "toggle", "set_brightness", "set_color",
    "set_temperature", "set_hvac_mode", "set_position", "set_volume", "volume_up", "volume_down",
    "mute", "unmute", "media_play", "media_pause", "media_stop", "open", "close", "stop",
    "lock", "unlock", "activate",
  ]],
]);

const labels = new Map([
  ["ssh.jev", "Interpret a remote computer request"],
  ["cli.run-command", "Run a server command"],
  ["gods-eye-view.open", "Open a remote view"],
  ["home-assistant.jev", "Interpret a home automation request"],
]);

function operationLabel(id: string, action?: string): string {
  if (action && operations.get(id)?.includes(action)) {
    if (action === "exec" || action === "shell") return "Run a shell command";

    if (action === "osascript" || action === "applescript") return "Run AppleScript";

    return action[0]!.toUpperCase() + action.slice(1).replaceAll("_", " ");
  }

  return labels.get(id) ?? (id.startsWith("whatsapp.") ? "WhatsApp request" : "Tool call");
}

const italian: readonly (readonly [prefix: string, label: string])[] = [
  ["ssh.", "comando sul computer remoto"],
  ["cli.", "comando sul server"],
  ["desktop.", "azione sul Mac"],
  ["t3code.", "azione su T3 Code"],
  ["home-assistant.", "azione in casa"],
  ["whatsapp.", "messaggio WhatsApp"],
  ["gods-eye-view.", "apertura di una vista remota"],
];

/** Says what kind of action waits, never its arguments. */
export function italianLabel(capabilityId: string): string {
  return italian.find(([prefix]) => capabilityId.startsWith(prefix))?.[1] ?? capabilityId;
}

const MAX_PREVIEW = 20_000;

/** The exact action, with characters that can hide or reorder text made visible. */
export function readable(preview: string | undefined): string | undefined {
  if (typeof preview !== "string" || !preview.trim()) return;

  const text = preview.replace(/[^\P{C}\n\t]|[\u2028\u2029]/gu, (character) =>
    `\\u{${character.codePointAt(0)!.toString(16)}}`);

  return text.length <= MAX_PREVIEW
    ? text
    : `${text.slice(0, MAX_PREVIEW)}\n… altri ${text.length - MAX_PREVIEW} caratteri non mostrati`;
}

export function describeRequest({ manifest, input }: ApprovalRequest): string {
  const label = operationLabel(manifest.id, actionOf(input));
  const count = input && typeof input === "object" ? Object.keys(input).length : 1;

  return `${label} · ${count} ${count === 1 ? "parameter" : "parameters"} hidden`;
}
