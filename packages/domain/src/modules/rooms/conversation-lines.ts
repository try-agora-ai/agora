import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { findAgentSummaries } from "../agents/index.ts";
import { findPeopleNamesEverInWorkspace } from "../identity/index.ts";
import type { RoomMessage } from "./rooms.repo.ts";

export type ConversationLine = {
  workspaceId: string;
  roomId: string;
  seq: number;
  at: number;
  speaker: { kind: "person" | "agent"; name: string; id?: string };
  text: string;
};

/**
 * #1307, #1328: the Room's conversation as the turn reads it: a call's line by its speaker, a message by its author's
 * name, an agent's with its id.
 */
export async function toConversationLines(
  deps: Pick<Deps, "db">,
  auth: AuthContext,
  roomId: string,
  messages: RoomMessage[],
): Promise<ConversationLine[]> {
  const ids = (type: "user" | "agent") => [
    ...new Set(messages.flatMap((m) => (m.author.type === type && m.speaker === undefined ? [m.author.id] : []))),
  ];
  const people = await findPeopleNamesEverInWorkspace(deps.db, auth, ids("user"));
  const agents = await findAgentSummaries(deps.db, auth, ids("agent"));
  return messages.map((message) => {
    const base = {
      workspaceId: auth.workspaceId,
      roomId,
      seq: message.seq,
      at: message.createdAt.getTime(),
      text: message.text,
    };
    if (message.speaker !== undefined) return { ...base, speaker: { kind: "person" as const, name: message.speaker } };
    if (message.author.type === "agent") {
      return {
        ...base,
        speaker: {
          kind: "agent" as const,
          name: agents.get(message.author.id)?.name ?? "Agent",
          id: message.author.id,
        },
      };
    }
    const id = message.author.type === "user" ? message.author.id : undefined;
    return { ...base, speaker: { kind: "person" as const, name: (id && people.get(id)) || "Someone" } };
  });
}
