import type { AuthContext } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import { findAgentSummaries } from "../agents/index.ts";
import { findPeopleNamesEverInWorkspace } from "../identity/index.ts";
import { canReadRoom } from "../policy/index.ts";
import { searchMessagesOfCaller, searchRoomsOfCaller } from "./rooms.repo.ts";

export type WorkSearch = {
  /** #711: an archived Room is found as any other, and says it is archived. */
  rooms: Array<{ id: string; name: string; archived: boolean }>;
  messages: Array<{
    roomId: string;
    roomName: string;
    roomArchived: boolean;
    seq: number;
    author: { type: "user" | "agent"; id: string; name: string };
    createdAt: Date;
    snippet: string;
  }>;
};

const ROOM_LIMIT = 10;
const MESSAGE_LIMIT = 20;
// How much of a message shows on each side of what matched; a shorter message shows whole.
const CONTEXT = 60;

/** The part of the text around the first place it contains the term, with "…" where it was cut. */
function snippetOf(text: string, term: string): string {
  if (text.length <= CONTEXT * 2 + term.length) return text;
  const at = Math.max(0, text.toLocaleLowerCase().indexOf(term.toLocaleLowerCase()));
  const start = Math.max(0, at - CONTEXT);
  const end = Math.min(text.length, at + term.length + CONTEXT);
  return `${start > 0 ? "…" : ""}${text.slice(start, end)}${end < text.length ? "…" : ""}`;
}

/**
 * #651: the search of Work. The Rooms the person is in, by name, and the messages of the Rooms they read, in their
 * workspace only. An Owner finds what is in the Rooms they are in; the others stay in All rooms, whose opening is
 * recorded (#21). The query never goes to a log: it is what the person typed, often a part of a message.
 */
export async function searchWork(deps: { db: Db }, auth: AuthContext, input: { query: string }): Promise<WorkSearch> {
  const term = input.query.trim();
  if (term === "") return { rooms: [], messages: [] };
  const [rooms, messages] = await Promise.all([
    searchRoomsOfCaller(deps.db, auth, term, ROOM_LIMIT),
    searchMessagesOfCaller(deps.db, auth, term, MESSAGE_LIMIT),
  ]);
  const read = <T extends { membership: { role: "admin" | "member"; status: "active" | "suspended" } }>(rows: T[]) =>
    rows.filter((row) => canReadRoom(auth, { membership: row.membership, workspaceRole: null }));
  const readable = read(messages);
  const authorIds = (type: "user" | "agent") => [
    ...new Set(readable.flatMap((message) => (message.author.type === type ? [message.author.id] : []))),
  ];
  const [people, agents] = await Promise.all([
    findPeopleNamesEverInWorkspace(deps.db, auth, authorIds("user")),
    findAgentSummaries(deps.db, auth, authorIds("agent")),
  ]);
  return {
    rooms: read(rooms).map((listed) => ({ id: listed.id, name: listed.name, archived: listed.archived })),
    messages: readable.map((message) => ({
      roomId: message.roomId,
      roomName: message.roomName,
      roomArchived: message.roomArchived,
      seq: message.seq,
      author: {
        ...message.author,
        name:
          (message.author.type === "user" ? people.get(message.author.id) : agents.get(message.author.id)?.name) ??
          "Someone",
      },
      createdAt: message.createdAt,
      snippet: snippetOf(message.text, term),
    })),
  };
}
