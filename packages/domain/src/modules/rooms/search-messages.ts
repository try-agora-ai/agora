import type { AuthContext } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import { findAgentIdsNamed, findAgentSummaries } from "../agents/index.ts";
import { findPeopleNamesEverInWorkspace, listPeople } from "../identity/index.ts";
import { canReadRoom } from "../policy/index.ts";
import { type MessageSearchQuery, parseMessageSearch, searchesSomething, splitPrefix } from "./message-search-query.ts";
import { type FoundMessage, searchMessagesFullTextOfCaller, searchRoomsOfCaller } from "./rooms.repo.ts";

/** A message a search found, as the person sees it: its Room, who wrote it and the part around what matched. */
export type MessageHit = {
  roomId: string;
  roomName: string;
  roomArchived: boolean;
  seq: number;
  author: { type: "user" | "agent"; id: string; name: string };
  createdAt: Date;
  snippet: string;
};

// How much of a message shows on each side of what matched; a shorter message shows whole.
const CONTEXT = 60;
// How many Rooms an `in:` may name: past it, the name is too vague to narrow anything.
const ROOMS_PER_NAME = 50;

/** The part of the text around the first place it contains one of the terms, with "…" where it was cut. */
export function snippetOf(text: string, terms: string[]): string {
  const lower = text.toLocaleLowerCase();
  const term = terms.find((each) => each !== "" && lower.includes(each.toLocaleLowerCase())) ?? "";
  if (text.length <= CONTEXT * 2 + term.length) return text;
  const at = Math.max(0, lower.indexOf(term.toLocaleLowerCase()));
  const start = Math.max(0, at - CONTEXT);
  const end = Math.min(text.length, at + term.length + CONTEXT);
  return `${start > 0 ? "…" : ""}${text.slice(start, end)}${end < text.length ? "…" : ""}`;
}

/** The words of the text, without the syntax of the search, for the snippet. */
const termsOf = (text: string) => text.split(/[\s"]+/).filter((word) => word !== "" && !word.startsWith("-"));

/**
 * ADR-0125: the messages that match the query in the Rooms the person reads, in their workspace. `from:` and `in:`
 * name people, agents and Rooms by the beginning of their names; a name that matches nobody finds nothing. Only Rooms
 * the person is an active member of are searched: an Owner finds what is in the Rooms they are in, as in Work's search
 * (#651). The query never goes to a log: it is what the person typed, often a part of a message.
 */
export async function searchMessages(
  deps: { db: Db },
  auth: AuthContext,
  input: { query: string; limit: number },
): Promise<MessageHit[]> {
  const query = parseMessageSearch(input.query);
  if (!searchesSomething(query)) return [];
  return findMessages(deps, auth, query, input.limit);
}

/** The search of `searchMessages`, for a query already read. */
export async function findMessages(
  deps: { db: Db },
  auth: AuthContext,
  query: MessageSearchQuery,
  limit: number,
): Promise<MessageHit[]> {
  const [roomIds, authors] = await Promise.all([
    roomsNamed(deps, auth, query.in),
    authorsNamed(deps, auth, query.from),
  ]);
  const { words, prefix, either } = splitPrefix(query.text);
  const found = await searchMessagesFullTextOfCaller(deps.db, auth, {
    words,
    prefix,
    either,
    roomIds,
    authors,
    authorType: query.authorType,
    after: query.after,
    before: query.before,
    limit,
  });
  return named(deps, auth, found, termsOf(query.text));
}

/** The person's Rooms whose name contains one of `names`; `undefined` when no `in:` was given. */
async function roomsNamed(deps: { db: Db }, auth: AuthContext, names: string[]): Promise<string[] | undefined> {
  if (names.length === 0) return undefined;
  const found = await Promise.all(names.map((name) => searchRoomsOfCaller(deps.db, auth, name, ROOMS_PER_NAME)));
  return [...new Set(found.flat().map((listed) => listed.id))];
}

/** The people and agents of the workspace whose name starts with one of `names`; `undefined` when no `from:`. */
async function authorsNamed(
  deps: { db: Db },
  auth: AuthContext,
  names: string[],
): Promise<Array<{ type: "user" | "agent"; id: string }> | undefined> {
  if (names.length === 0) return undefined;
  const lower = names.map((name) => name.toLocaleLowerCase());
  const [people, agents] = await Promise.all([
    listPeople(deps.db, auth),
    Promise.all(names.map((name) => findAgentIdsNamed(deps.db, auth, name))),
  ]);
  const startsWith = (name: string) => {
    const full = name.toLocaleLowerCase();
    // "Ana Lima" is found by "ana", "ana lima" and "lima".
    return lower.some((each) => full.startsWith(each) || full.split(/\s+/).some((part) => part.startsWith(each)));
  };
  return [
    ...people.filter((person) => startsWith(person.name)).map((person) => ({ type: "user" as const, id: person.id })),
    ...[...new Set(agents.flat())].map((id) => ({ type: "agent" as const, id })),
  ];
}

/** The found messages the policy lets the person read, with their authors' names and a snippet. */
async function named(deps: { db: Db }, auth: AuthContext, found: FoundMessage[], terms: string[]) {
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
    snippet: snippetOf(message.text, terms),
  }));
}
