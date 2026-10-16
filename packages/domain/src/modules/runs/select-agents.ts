import type { Mention } from "../rooms/index.ts";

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
