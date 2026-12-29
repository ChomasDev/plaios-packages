/** Shared by the browser and the host. The page runs the agent, so it outlives the sentence and the call that started it. */
export const AGENT_TOOL = "plaios_agent";

export type AgentRequest = { action: "start"; task: string } | { action: "show" };

const MAX_TASK = 4_000;

export const agentTool = {
  name: AGENT_TOOL,
  description: [
    "Start an agent that works by itself on the owner's screen and goes on after the call, or show the latest one.",
    "Start one when they ask for an agent or a sub-agent, or when the work needs more than a few quick steps.",
    "If they ask about an agent whose request was interrupted before it finished, start it now.",
    "It ends this request, so call it last.",
  ].join(" "),
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["action", "task"],
    properties: {
      action: { type: "string", enum: ["start", "show"] },
      task: {
        type: "string",
        description: "For start: the whole assignment, in the owner's language. The agent has not heard the call, so include every name, detail and limit they gave, and nothing they did not ask for. Empty for show.",
      },
    },
  },
};

export function agentRequest(value: unknown): AgentRequest | undefined {
  if (!value || typeof value !== "object") return;

  const { action, task } = value as Record<string, unknown>;
  if (action === "show") return { action };

  const isValid = action === "start" && typeof task === "string" && task.trim() && task.length <= MAX_TASK && !task.includes("\0");

  return isValid ? { action, task: task.trim() } : undefined;
}
