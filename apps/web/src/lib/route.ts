/** Where in Work the address points: the home, or one Room by its public id. */
export type Route = { kind: "home" } | { kind: "room"; roomId: string };

const ROOM_PATH = /^\/rooms\/([^/]+)\/?$/;

export function routeOf(pathname: string): Route {
  const match = ROOM_PATH.exec(pathname);
  return match?.[1] ? { kind: "room", roomId: decodeURIComponent(match[1]) } : { kind: "home" };
}

export const roomPath = (roomId: string) => `/rooms/${encodeURIComponent(roomId)}`;
