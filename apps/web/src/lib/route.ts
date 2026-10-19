/**
 * Where in Work the address points: the home, one Room by its public id, a Room address whose id cannot be read,
 * which is shown like a Room that does not exist, Library → Agents, or Library → Collections: the list, New
 * collection, one Collection by its public id and its editor (#258).
 */
export type Route =
  | { kind: "home" }
  | { kind: "room"; roomId: string }
  | { kind: "room-not-found" }
  | { kind: "agents" }
  | { kind: "collections" }
  | { kind: "new-collection" }
  | { kind: "collection"; collectionId: string }
  | { kind: "edit-collection"; collectionId: string };

export const AGENTS_PATH = "/library/agents";
export const COLLECTIONS_PATH = "/library/collections";

const ROOM_PATH = /^\/rooms\/([^/]+)\/?$/;
const COLLECTION_PATH = /^\/library\/collections\/([^/]+)(\/edit)?\/?$/;

export function routeOf(pathname: string): Route {
  const path = pathname.replace(/\/$/, "");
  if (path === AGENTS_PATH) return { kind: "agents" };
  if (path === COLLECTIONS_PATH) return { kind: "collections" };
  if (path === `${COLLECTIONS_PATH}/new`) return { kind: "new-collection" };
  const collection = COLLECTION_PATH.exec(pathname);
  if (collection?.[1]) {
    // An id that is not one reads as a Collection that does not exist, as the API answers it.
    const collectionId = safeDecode(collection[1]) ?? collection[1];
    return collection[2] ? { kind: "edit-collection", collectionId } : { kind: "collection", collectionId };
  }
  const match = ROOM_PATH.exec(pathname);
  if (!match?.[1]) return { kind: "home" };
  try {
    return { kind: "room", roomId: decodeURIComponent(match[1]) };
  } catch {
    // A malformed escape such as "%" or "%E0%A4%A" names no Room; it must not take Work down.
    return { kind: "room-not-found" };
  }
}

export const roomPath = (roomId: string) => `/rooms/${encodeURIComponent(roomId)}`;

export const collectionPath = (collectionId: string) => `${COLLECTIONS_PATH}/${encodeURIComponent(collectionId)}`;

function safeDecode(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

/** Manage → Members, only for Owners (#127). */
export const MEMBERS_PATH = "/manage/members";

/** Manage → All rooms, only for Owners (#21). */
export const ALL_ROOMS_PATH = "/manage/rooms";

/** Manage → Runs, only for Owners (#22). */
export const RUNS_PATH = "/manage/runs";

/** Manage is for Owners only; All rooms and Runs have their addresses, and any other address under Manage opens Members. */
export const isManagePath = (pathname: string) => pathname === "/manage" || pathname.startsWith("/manage/");

/** Where an invite link lands, with the token in the fragment (ADR-0026). */
export const INVITE_PATH = "/invite";
