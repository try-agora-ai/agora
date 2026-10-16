/**
 * Where in Work the address points: the home, one Room by its public id, a Room address whose id cannot be read,
 * which is shown like a Room that does not exist, Library → Agents, or Manage → All rooms (#21).
 */
export type Route =
  | { kind: "home" }
  | { kind: "room"; roomId: string }
  | { kind: "room-not-found" }
  | { kind: "agents" }
  | { kind: "all-rooms" };

export const AGENTS_PATH = "/library/agents";

/** Manage → All rooms, only for Owners (#21); `/manage` opens it too, the only page Manage has here. */
export const ALL_ROOMS_PATH = "/manage/rooms";

const ROOM_PATH = /^\/rooms\/([^/]+)\/?$/;

export function routeOf(pathname: string): Route {
  const path = pathname.replace(/\/$/, "");
  if (path === AGENTS_PATH) return { kind: "agents" };
  if (path === ALL_ROOMS_PATH || path === "/manage") return { kind: "all-rooms" };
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
