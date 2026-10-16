/**
 * Where in Work the address points: the home, one Room by its public id, a Room address whose id cannot be read,
 * which is shown like a Room that does not exist, or Library → Agents.
 */
export type Route =
  | { kind: "home" }
  | { kind: "room"; roomId: string }
  | { kind: "room-not-found" }
  | { kind: "agents" };

export const AGENTS_PATH = "/library/agents";

const ROOM_PATH = /^\/rooms\/([^/]+)\/?$/;

export function routeOf(pathname: string): Route {
  if (pathname.replace(/\/$/, "") === AGENTS_PATH) return { kind: "agents" };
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

/** Manage → Members, only for Owners (#127). */
export const MEMBERS_PATH = "/manage/members";

/** Manage is for Owners only; any address under it opens Members, the only page it has. */
export const isManagePath = (pathname: string) => pathname === "/manage" || pathname.startsWith("/manage/");

/** Where an invite link lands, with the token in the fragment (ADR-0026). */
export const INVITE_PATH = "/invite";
