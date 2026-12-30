import type { ApprovalSubject, Capability, CapabilityManifest } from "@plaios/core/domain";
import {
  SshRemoteClient,
  publicDevices,
  type PublicDevice,
  type RemoteCommandInput as SshControlInput,
  type RemoteCommandOutput as SshControlOutput,
  type RemoteDevice,
} from "@plaios/remote-client";

export interface SshDashboard {
  devices: PublicDevice[];
  updatedAt: string;
  actions: {
    refresh(): Promise<SshDashboard>;
    control(input: SshControlInput): Promise<SshControlOutput>;
  };
}

const DOCS = `# control_remote_computer

Structured control of paired Macs and Linux hosts over SSH: list devices, status, open/quit apps, open URLs, notify, lock or sleep/wake the display, set volume, speak, screenshot, and raw shell or AppleScript.

## When to use
- You already know the exact action and device, or you need \`exec\`/\`osascript\` with a precise command.
- For a plain natural-language request ("apri Safari sul Mac") prefer \`control_remote_computer_jev\`: it parses the text itself and remembers user protocols.
- Not for Home Assistant devices (lights, TV, cameras) or for commands on the Agent OS server itself (use the CLI capability).

## Inputs
- \`{"action": "list", "deviceId": null}\` to see paired computers (ids and names); call it first when unsure.
- \`{"action": "open_app", "deviceId": "mac-studio", "app": "Safari"}\`
- \`{"action": "exec", "deviceId": "mac-studio", "command": "df -h /"}\`
\`deviceId\` accepts an id or a name. URLs go in \`command\` (or \`text\`), spoken/notification text in \`text\`, volume 0-100 in \`value\`.

## Limits and failures
- Each command times out (default 15s, call timeout 20s); output is truncated to \`maxOutputBytes\`.
- \`open_app\`, \`quit_app\` and \`osascript\` are macOS-only; on Linux they fail with \`VALIDATION_ERROR\`.
- Errors: \`NO_DEVICES\`, \`DEVICE_NOT_FOUND\` (the message lists paired names; ask the user which one), \`MISSING_KEY\`, \`SSH_FAILED\` (retryable: host offline or unreachable).
- A non-zero exit is still a successful call: read \`summary\` and \`stderr\`.
- \`exec\` and \`osascript\` run as the paired user. PLAIOS can show the owner the exact command and wait for a yes before it starts. Without that gate it starts at once, so ask the user before anything destructive (deleting files, shutdown, killing processes).
- \`screenshot\` copies the image to the server and returns \`localPath\`.
`;

const manifest: CapabilityManifest = {
  id: "ssh.control",
  version: "1.0.0",
  name: "control_remote_computer",
  description:
    "Controls paired computers over SSH. List devices, check status, open or quit macOS apps, change volume, lock the screen, speak, take a screenshot, or run a command on a named Mac or Linux host.",
  inputSchema: {
    type: "object",
    properties: {
      deviceId: { type: ["string", "null"], description: "Paired device id or name." },
      action: {
        type: "string",
        enum: [
          "list",
          "status",
          "exec",
          "open_app",
          "open_url",
          "quit_app",
          "notify",
          "lock",
          "sleep_display",
          "wake_display",
          "set_volume",
          "speak",
          "screenshot",
          "osascript",
        ],
      },
      command: { type: ["string", "null"] },
      app: { type: ["string", "null"] },
      text: { type: ["string", "null"] },
      value: { type: ["number", "null"] },
    },
    required: ["action"],
    additionalProperties: false,
  },
  outputSchema: {
    type: "object",
    properties: {
      deviceId: { type: ["string", "null"] },
      action: { type: "string" },
      devices: { type: "array" },
      stdout: { type: "string" },
      stderr: { type: "string" },
      summary: { type: "string" },
      localPath: { type: "string" },
    },
    required: ["deviceId", "action", "devices", "stdout", "stderr", "summary"],
    additionalProperties: false,
  },
  permissions: ["network.ssh", "remote.control"],
  tags: ["ssh", "macos", "mac", "computer", "remote", "desktop"],
  execution: { timeoutMs: 20_000, idempotent: false },
  examples: [
    { request: "What Macs are paired?", arguments: { action: "list", deviceId: null } },
    { request: "Open Safari on the Mac", arguments: { action: "open_app", deviceId: "mac", app: "Safari" } },
  ],
};

export class SshCapability
  extends SshRemoteClient
  implements Capability<SshControlInput, SshControlOutput>
{
  readonly manifest = manifest;

  uiComponents() {
    return [];
  }

  docs(): string {
    return DOCS;
  }

  override listDevices(): RemoteDevice[] {
    return this.devices;
  }

  /** The owner reads where it runs and the exact words. */
  approvalSubject({ deviceId, action, command, app, text, value }: SshControlInput): ApprovalSubject {
    const words = [command, app, text, value].filter((word) => word !== null && word !== undefined && word !== "");
    const preview = `${deviceId || "computer non indicato"}, ${[action, ...words].join(" ")}`;

    return {
      preview,
      scope: { key: JSON.stringify([deviceId, action, command, app, text, value]), label: preview },
    };
  }

  async microfrontendData(): Promise<SshDashboard> {
    return {
      devices: publicDevices(this.devices),
      updatedAt: new Date().toISOString(),
      actions: {
        refresh: async () => this.microfrontendData(),
        control: async (input) => {
          const result = await this.execute(input, {
            runId: "ui",
            callId: "ui",
            startedAt: new Date(),
          });
          if (!result.success) throw new Error(result.error.message);
          return result.data;
        },
      },
    };
  }
}
