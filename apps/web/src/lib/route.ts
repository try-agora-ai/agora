/**
 * Where in Work the address points: the home, one Room by its public id, a Room address whose id cannot be read,
 * which is shown like a Room that does not exist, Library → Agents and its New agent (#647), Library → Collections: the list, New
 * collection, one Collection by its public id and its editor (#258), or Library → Connections: the list, Files and
 * one Connection by its public id (#257), or Library → Tools: the list and one Tool by its public id (#390).
 */
export type Route =
  | { kind: "home" }
  | { kind: "room"; roomId: string }
  | { kind: "room-not-found" }
  | { kind: "agents" }
  | { kind: "new-agent" }
  | { kind: "edit-agent"; agentId: string }
  | { kind: "collections" }
  | { kind: "new-collection" }
  | { kind: "collection"; collectionId: string }
  | { kind: "edit-collection"; collectionId: string }
  | { kind: "connections" }
  | { kind: "files" }
  | { kind: "connection"; connectionId: string }
  | { kind: "tools" }
  | { kind: "tool"; toolId: string };

export const AGENTS_PATH = "/library/agents";
/** #647: Library → Agents with the editor of a new agent open, where "Create your first agent" leads. */
export const NEW_AGENT_PATH = `${AGENTS_PATH}/new`;
export const COLLECTIONS_PATH = "/library/collections";
export const CONNECTIONS_PATH = "/library/connections";
export const TOOLS_PATH = "/library/tools";
// Files is a Connection of the list (design/240-library-connections, decision 2), at an address of its own.
export const FILES_PATH = `${CONNECTIONS_PATH}/files`;

const ROOM_PATH = /^\/rooms\/([^/]+)\/?$/;
const EDIT_AGENT_PATH = /^\/library\/agents\/([^/]+)\/edit\/?$/;
const COLLECTION_PATH = /^\/library\/collections\/([^/]+)(\/edit)?\/?$/;
const CONNECTION_PATH = /^\/library\/connections\/([^/]+)\/?$/;
const TOOL_PATH = /^\/library\/tools\/([^/]+)\/?$/;

export function routeOf(pathname: string): Route {
  const path = pathname.replace(/\/$/, "");
  if (path === AGENTS_PATH) return { kind: "agents" };
  if (path === NEW_AGENT_PATH) return { kind: "new-agent" };
  const editAgent = EDIT_AGENT_PATH.exec(pathname);
  // An id that is not one reads as an agent that is not in the catalog, which closes the editor.
  if (editAgent?.[1]) return { kind: "edit-agent", agentId: safeDecode(editAgent[1]) ?? editAgent[1] };
  if (path === COLLECTIONS_PATH) return { kind: "collections" };
  if (path === `${COLLECTIONS_PATH}/new`) return { kind: "new-collection" };
  if (path === CONNECTIONS_PATH) return { kind: "connections" };
  if (path === TOOLS_PATH) return { kind: "tools" };
  const tool = TOOL_PATH.exec(pathname);
  // An id that is not one reads as a Tool that does not exist, as the API answers it.
  if (tool?.[1]) return { kind: "tool", toolId: safeDecode(tool[1]) ?? tool[1] };
  // Before the Connection by id: "files" is not one.
  if (path === FILES_PATH) return { kind: "files" };
  const connection = CONNECTION_PATH.exec(pathname);
  // An id that is not one reads as a Connection that does not exist, as the API answers it.
  if (connection?.[1]) return { kind: "connection", connectionId: safeDecode(connection[1]) ?? connection[1] };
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

/** The page of Library a route is on, or `null` out of Library; read from the address alone, before Library loads. */
export function libraryPageOf(route: Route): "agents" | "collections" | "connections" | "tools" | null {
  switch (route.kind) {
    case "agents":
    case "new-agent":
    case "edit-agent":
      return "agents";
    case "collections":
    case "new-collection":
    case "collection":
    case "edit-collection":
      return "collections";
    case "connections":
    case "files":
    case "connection":
      return "connections";
    case "tools":
    case "tool":
      return "tools";
    default:
      return null;
  }
}

export const roomPath = (roomId: string) => `/rooms/${encodeURIComponent(roomId)}`;

export const collectionPath = (collectionId: string) => `${COLLECTIONS_PATH}/${encodeURIComponent(collectionId)}`;

export const toolPath = (toolId: string) => `${TOOLS_PATH}/${encodeURIComponent(toolId)}`;

/** #648: Library → Agents with the editor of the agent open, where the line of a run that failed leads. */
export const editAgentPath = (agentId: string) => `${AGENTS_PATH}/${encodeURIComponent(agentId)}/edit`;

export const connectionPath = (connectionId: string) => `${CONNECTIONS_PATH}/${encodeURIComponent(connectionId)}`;

function safeDecode(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

/** Manage → People, only for Owners (#418). */
export const PEOPLE_PATH = "/manage/people";

/** Manage → All rooms, only for Owners (#21). */
export const ALL_ROOMS_PATH = "/manage/rooms";

/** Manage → Runs, only for Owners (#22). */
export const RUNS_PATH = "/manage/runs";

const RUN_PATH = /^\/manage\/runs\/([^/]+)\/?$/;

/** #648: Manage → Runs with the detail of one run open, where the line of a run that failed in a Room leads. */
export const runPath = (runId: string) => `${RUNS_PATH}/${encodeURIComponent(runId)}`;

/** Whether the address is Manage → Runs, with the run whose detail it opens (#648); `null` anywhere else. */
export function runsRouteOf(pathname: string): { runId: string | null } | null {
  if (pathname.replace(/\/$/, "") === RUNS_PATH) return { runId: null };
  const run = RUN_PATH.exec(pathname);
  return run?.[1] ? { runId: safeDecode(run[1]) ?? run[1] } : null;
}

/** Manage is for Owners only; All rooms and Runs have their addresses, and any other address under Manage opens People. */
export const isManagePath = (pathname: string) => pathname === "/manage" || pathname.startsWith("/manage/");

/** Where an invite link lands, with the token in the fragment (ADR-0026). */
export const INVITE_PATH = "/invite";
