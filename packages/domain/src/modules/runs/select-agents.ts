import type { AgentRequestRefusal, Mention } from "../rooms/index.ts";

/**
 * The agents a message calls (#18, item 1), without a language model: the agents it mentions that are in the Room,
 * once each, in the message's order. Only a person's message calls anyone; a message of an agent never calls an
 * agent, even with a mention (epic #1).
 */
export function selectAgentsToRun(message: {
  authorType: "user" | "agent" | "system";
  mentions: Mention[];
  agentsInRoom: string[];
}): string[] {
  if (message.authorType !== "user") return [];
  const inRoom = new Set(message.agentsInRoom);
  const called = message.mentions.flatMap((mention) =>
    mention.type === "agent" && inRoom.has(mention.id) ? [mention.id] : [],
  );
  return [...new Set(called)];
}

/**
 * #383 (P1 of epic #4): whether a person's message may call `agentIds`: at most `maxAgents` of them, and none that
 * already has `maxQueued` requests waiting in the Room (`queuedByAgent`). A refusal refuses the whole message.
 */
export function refuseAgentRequests(input: {
  agentIds: string[];
  queuedByAgent: Map<string, number>;
  maxAgents: number;
  maxQueued: number;
}): AgentRequestRefusal | undefined {
  if (input.agentIds.length > input.maxAgents) return { code: "too_many_agents" };
  const full = input.agentIds.find((agentId) => (input.queuedByAgent.get(agentId) ?? 0) >= input.maxQueued);
  return full === undefined ? undefined : { code: "agent_queue_full", agentId: full };
}
