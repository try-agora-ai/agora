import type { AuthContext } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import { findAgentSummaries } from "../agents/index.ts";
import { findPeopleNamesEverInWorkspace } from "../identity/index.ts";
import { canReadRoom } from "../policy/index.ts";
import { parseMessageSearch, searchesSomething } from "./message-search-query.ts";
import { searchMessagesOfCaller, searchRoomsOfCaller } from "./rooms.repo.ts";
import { findMessages, snippetOf } from "./search-messages.ts";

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

/**
 * #651: the search of Work. The Rooms the person is in, by name, and the messages of the Rooms they read, in their
 * workspace only. An Owner finds what is in the Rooms they are in; the others stay in All rooms, whose opening is
 * recorded (#21). The query never goes to a log: it is what the person typed, often a part of a message.
 * ADR-0125: the messages are found by the full-text search, with the filters of `searchMessages` (`from:`, `in:`,
 * dates, `is:agent`); a query without a letter or digit (`40%`) still finds the text as typed.
 */
export async function searchWork(deps: { db: Db }, auth: AuthContext, input: { query: string }): Promise<WorkSearch> {
  const term = input.query.trim();
  if (term === "") return { rooms: [], messages: [] };
  const query = parseMessageSearch(term);
  const filtered = query.text !== term;
  const worded = /[\p{L}\p{N}]/u.test(query.text);
  const [rooms, messages] = await Promise.all([
    filtered || query.text === "" ? [] : searchRoomsOfCaller(deps.db, auth, query.text, ROOM_LIMIT),
    worded || (filtered && searchesSomething(query))
      ? findMessages(deps, auth, query, MESSAGE_LIMIT)
      : textAsTyped(deps, auth, term),
  ]);
  const read = <T extends { membership: { role: "admin" | "member"; status: "active" | "suspended" } }>(rows: T[]) =>
    rows.filter((row) => canReadRoom(auth, { membership: row.membership, workspaceRole: null }));
  return {
    rooms: read(rooms).map((listed) => ({ id: listed.id, name: listed.name, archived: listed.archived })),
    messages,
  };
}

/** #651: the messages that contain the text as typed, for a query the full-text search has no word in. */
async function textAsTyped(deps: { db: Db }, auth: AuthContext, term: string): Promise<WorkSearch["messages"]> {
  const found = await searchMessagesOfCaller(deps.db, auth, term, MESSAGE_LIMIT);
  const readable = found.filter((row) => canReadRoom(auth, { membership: row.membership, workspaceRole: null }));
  const authorIds = (type: "user" | "agent") => [
    ...new Set(readable.flatMap((message) => (message.author.type === type ? [message.author.id] : []))),
  ];
  const [people, agents] = await Promise.all([
    findPeopleNamesEverInWorkspace(deps.db, auth, authorIds("user")),
    findAgentSummaries(deps.db, auth, authorIds("agent")),
  ]);
  return readable.map((message) => ({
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
    snippet: snippetOf(message.text, [term]),
  }));
}
