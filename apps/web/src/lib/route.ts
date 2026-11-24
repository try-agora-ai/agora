/**
 * Where in Work the address points: the home, one Room by its public id, a Room address whose id cannot be read,
 * which is shown like a Room that does not exist, Library → Agents with New agent (#647) and an agent's editor (#431), Library → Collections: the list, New
 * collection, one Collection by its public id and its editor (#258), or Library → Connections: the list, Files and
 * one Connection by its public id (#257), or Library → Tools: the list and one Tool by its public id (#390), or
 * Library → Skills: the list and one Skill by its public id (#645), or the personal chat (ADR-0086, #801): its home,
 * one conversation by its public id, a conversation's address whose id cannot be read.
 */
export type Route =
  | { kind: "home" }
  | { kind: "room"; roomId: string }
  | { kind: "room-not-found" }
  | { kind: "new-conversation"; asking?: string }
  | { kind: "conversation"; conversationId: string }
  | { kind: "conversation-not-found" }
  | { kind: "agents" }
  /** #763: New agent ▾ With Metis opens the editor on Metis; From scratch, on the form. */
  | { kind: "new-agent" }
  | { kind: "new-agent-from-scratch" }
  | { kind: "edit-agent"; agentId: string }
  | { kind: "agent"; agentId: string }
  | { kind: "collections" }
  /** #739: `fromConnectionId` opens it with what that Connection syncs already picked. */
  | { kind: "new-collection"; fromConnectionId: string | null }
  | { kind: "collection"; collectionId: string }
  | { kind: "edit-collection"; collectionId: string }
  | { kind: "connections" }
  | { kind: "files" }
  | { kind: "connection"; connectionId: string }
  | { kind: "tools" }
  | { kind: "tool"; toolId: string }
  | { kind: "skills" }
  | { kind: "skill"; skillId: string }
  /** #777: the editor of a Skill, over the list (New skill) or over the Skill's page (Edit). */
  | { kind: "new-skill" }
  /** #764: Create skill ▾ From scratch; New skill's own address is With Metis. */
  | { kind: "new-skill-from-scratch" }
  | { kind: "edit-skill"; skillId: string }
  | { kind: "accounts" }
  /** ADR-0123: Library → Routines; `?agentId=` narrows the list to one agent's. */
  | { kind: "routines" }
  /** #474: any address under Manage, in Work's shell; an Owner's page of it is `managePageOf`. */
  | { kind: "manage" }
  /** ADR-0126: "Waiting on you", what needs the person. */
  | { kind: "waiting" }
  /** ADR-0125: the search of messages, with its filters. */
  | { kind: "search" };

/** #801: the home of the personal chat, where the first message starts a conversation. */
export const NEW_CONVERSATION_PATH = "/conversations";
export const NEW_SKILL_CONVERSATION_PATH = `${NEW_CONVERSATION_PATH}/new/skill`;
export const AGENTS_PATH = "/library/agents";
/**
 * #647: Library → Agents with the editor of a new agent open, where "Create your first agent" leads; #763, New agent ▾
 * With Metis, which opens it on Metis.
 */
export const NEW_AGENT_PATH = `${AGENTS_PATH}/new`;
/** #763: New agent ▾ From scratch, the editor of a new agent open on its form. */
export const NEW_AGENT_FROM_SCRATCH_PATH = `${NEW_AGENT_PATH}/scratch`;
export const COLLECTIONS_PATH = "/library/collections";
export const CONNECTIONS_PATH = "/library/connections";
export const TOOLS_PATH = "/library/tools";
export const SKILLS_PATH = "/library/skills";
/** #777: Library → Skills with the editor of a new Skill open over it. */
export const NEW_SKILL_PATH = `${SKILLS_PATH}/new`;
/** #764: Create skill ▾ From scratch, the editor of a new Skill open on Summary. */
export const NEW_SKILL_FROM_SCRATCH_PATH = `${NEW_SKILL_PATH}/scratch`;
/** #624: the person's own accounts on the personal Tools; any person of the workspace opens it. */
export const ACCOUNTS_PATH = "/accounts";
/** ADR-0123: Library → Routines, the person's own (an Owner's, all of the workspace). */
export const ROUTINES_PATH = "/library/routines";
/** Library → Routines, narrowed to one agent's when `agentId` is given. */
export const routinesPath = (agentId?: string) =>
  agentId === undefined ? ROUTINES_PATH : `${ROUTINES_PATH}?agentId=${encodeURIComponent(agentId)}`;
/** ADR-0126: "Waiting on you". */
export const WAITING_PATH = "/waiting";
/** ADR-0125: the search of messages. */
export const SEARCH_PATH = "/search";
// Files is a Connection of the list (design/240-library-connections, decision 2), at an address of its own.
export const FILES_PATH = `${CONNECTIONS_PATH}/files`;

const ROOM_PATH = /^\/rooms\/([^/]+)\/?$/;
const CONVERSATION_PATH = /^\/conversations\/([^/]+)\/?$/;
const COLLECTION_PATH = /^\/library\/collections\/([^/]+)(\/edit)?\/?$/;
const NEW_COLLECTION_FROM_PATH = /^\/library\/collections\/new\/from\/([^/]+)\/?$/;
const CONNECTION_PATH = /^\/library\/connections\/([^/]+)\/?$/;
const TOOL_PATH = /^\/library\/tools\/([^/]+)\/?$/;
const SKILL_PATH = /^\/library\/skills\/([^/]+)\/?$/;
const EDIT_SKILL_PATH = /^\/library\/skills\/([^/]+)\/edit\/?$/;
const EDIT_AGENT_PATH = /^\/library\/agents\/([^/]+)\/edit\/?$/;
const AGENT_PATH = /^\/library\/agents\/([^/]+)\/?$/;

export function routeOf(pathname: string): Route {
  if (isManagePath(pathname)) return { kind: "manage" };
  const path = pathname.replace(/\/$/, "");
  if (path === NEW_CONVERSATION_PATH) return { kind: "new-conversation" };
  if (path === WAITING_PATH) return { kind: "waiting" };
  if (path === SEARCH_PATH) return { kind: "search" };
  // #848: opening the home prepares a message without sending it.
  if (path === NEW_SKILL_CONVERSATION_PATH) return { kind: "new-conversation", asking: "Help me create a new skill" };
  const conversation = CONVERSATION_PATH.exec(pathname);
  if (conversation?.[1]) {
    const conversationId = safeDecode(conversation[1]);
    // A malformed escape names no conversation, as it names no Room.
    return conversationId === null ? { kind: "conversation-not-found" } : { kind: "conversation", conversationId };
  }
  if (path === AGENTS_PATH) return { kind: "agents" };
  // The address may carry `?agentId=`, which the page reads; the route is the path alone.
  if (path.split("?")[0]?.replace(/\/$/, "") === ROUTINES_PATH) return { kind: "routines" };
  if (path === NEW_AGENT_PATH) return { kind: "new-agent" };
  if (path === NEW_AGENT_FROM_SCRATCH_PATH) return { kind: "new-agent-from-scratch" };
  const editAgent = EDIT_AGENT_PATH.exec(pathname);
  // An id that is not one reads as an agent that does not exist, as the API answers it.
  if (editAgent?.[1]) return { kind: "edit-agent", agentId: safeDecode(editAgent[1]) ?? editAgent[1] };
  // #429: an agent's page, Info and Used by.
  const agent = AGENT_PATH.exec(pathname);
  if (agent?.[1]) return { kind: "agent", agentId: safeDecode(agent[1]) ?? agent[1] };
  if (path === COLLECTIONS_PATH) return { kind: "collections" };
  if (path === `${COLLECTIONS_PATH}/new`) return { kind: "new-collection", fromConnectionId: null };
  const newCollectionFrom = NEW_COLLECTION_FROM_PATH.exec(pathname);
  if (newCollectionFrom?.[1]) {
    return { kind: "new-collection", fromConnectionId: safeDecode(newCollectionFrom[1]) ?? newCollectionFrom[1] };
  }
  if (path === CONNECTIONS_PATH) return { kind: "connections" };
  if (path === TOOLS_PATH) return { kind: "tools" };
  if (path === SKILLS_PATH) return { kind: "skills" };
  // Before a Skill by id: "new" is not one.
  if (path === NEW_SKILL_PATH) return { kind: "new-skill" };
  if (path === NEW_SKILL_FROM_SCRATCH_PATH) return { kind: "new-skill-from-scratch" };
  const editSkill = EDIT_SKILL_PATH.exec(pathname);
  if (editSkill?.[1]) return { kind: "edit-skill", skillId: safeDecode(editSkill[1]) ?? editSkill[1] };
  if (path === ACCOUNTS_PATH) return { kind: "accounts" };
  const skill = SKILL_PATH.exec(pathname);
  // An id that is not one reads as a Skill that does not exist, as the API answers it.
  if (skill?.[1]) return { kind: "skill", skillId: safeDecode(skill[1]) ?? skill[1] };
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
export function libraryPageOf(
  route: Route,
): "agents" | "collections" | "connections" | "tools" | "skills" | "accounts" | "routines" | null {
  switch (route.kind) {
    case "agents":
    case "new-agent":
    case "new-agent-from-scratch":
    case "edit-agent":
    case "agent":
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
    case "skills":
    case "skill":
    case "new-skill":
    case "new-skill-from-scratch":
    case "edit-skill":
      return "skills";
    // #624: a page of Library's area, which no item of its navigation names.
    case "accounts":
      return "accounts";
    case "routines":
      return "routines";
    default:
      return null;
  }
}

export const conversationPath = (conversationId: string) =>
  `${NEW_CONVERSATION_PATH}/${encodeURIComponent(conversationId)}`;

export const roomPath = (roomId: string) => `/rooms/${encodeURIComponent(roomId)}`;

export const collectionPath = (collectionId: string) => `${COLLECTIONS_PATH}/${encodeURIComponent(collectionId)}`;

export const agentPath = (agentId: string) => `${AGENTS_PATH}/${encodeURIComponent(agentId)}`;

export const editAgentPath = (agentId: string) => `${AGENTS_PATH}/${encodeURIComponent(agentId)}/edit`;

export const toolPath = (toolId: string) => `${TOOLS_PATH}/${encodeURIComponent(toolId)}`;

export const skillPath = (skillId: string) => `${SKILLS_PATH}/${encodeURIComponent(skillId)}`;

export const editSkillPath = (skillId: string) => `${skillPath(skillId)}/edit`;

/**
 * The page an address shows, under the editor it may open: an editor of an agent (#741) or of a Skill (#777) opens
 * over the list or the Skill's page, which stays the page. Opening and closing it is no move to another page (#475),
 * so the focus goes to the editor and back to what opened it, not to the page's title.
 */
export function pagePathOf(path: string): string {
  const route = routeOf(path);
  switch (route.kind) {
    case "new-agent":
    case "new-agent-from-scratch":
    case "edit-agent":
      return AGENTS_PATH;
    case "new-skill":
    case "new-skill-from-scratch":
      return SKILLS_PATH;
    case "edit-skill":
      return skillPath(route.skillId);
    default:
      return path;
  }
}

/** #739: New collection with what the Connection syncs already picked, where the end of its sync choice leads. */
export const newCollectionFromPath = (connectionId: string) =>
  `${COLLECTIONS_PATH}/new/from/${encodeURIComponent(connectionId)}`;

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

/** Manage → Governance, only for Owners (#948). */
export const GOVERNANCE_PATH = "/manage/governance";

/** Manage → Security, only for Owners (#997, ADR-0107). */
export const SECURITY_PATH = "/manage/security";

/** Manage → Models, only for Owners (#950). */
export const MODELS_PATH = "/manage/models";

/** Manage → Runs, only for Owners (#22). */
export const RUNS_PATH = "/manage/runs";

/** Manage → Usage, for Owners and Managers (#949, ADR-0107), in credits (#1340). */
export const USAGE_PATH = "/manage/usage";

/** #1340: Manage → Billing, only for Owners: the plan, the credits and the storage. */
export const BILLING_PATH = "/manage/billing";

const RUN_PATH = /^\/manage\/runs\/([^/]+)\/?$/;

/** #648: Manage → Runs with the detail of one run open, where the line of a run that failed in a Room leads. */
export const runPath = (runId: string) => `${RUNS_PATH}/${encodeURIComponent(runId)}`;

/** Whether the address is Manage → Runs, with the run whose detail it opens (#648); `null` anywhere else. */
function runsRouteOf(pathname: string): { runId: string | null } | null {
  if (pathname.replace(/\/$/, "") === RUNS_PATH) return { runId: null };
  const run = RUN_PATH.exec(pathname);
  return run?.[1] ? { runId: safeDecode(run[1]) ?? run[1] } : null;
}

/** Manage is for Owners only; All rooms, Governance, Runs, Models, Usage, Billing and Security have their addresses, and any other address under Manage opens People. */
const isManagePath = (pathname: string) => pathname === "/manage" || pathname.startsWith("/manage/");

/** #474: the page of Manage an address under Manage is on, in Work's shell; People when it names no other. */
export type ManagePage =
  | { page: "members" }
  | { page: "all-rooms" }
  | { page: "governance" }
  | { page: "security" }
  | { page: "models" }
  | { page: "runs"; runId: string | null }
  | { page: "usage" }
  | { page: "billing" };

export function managePageOf(pathname: string): ManagePage {
  if (pathname.replace(/\/$/, "") === ALL_ROOMS_PATH) return { page: "all-rooms" };
  if (pathname.replace(/\/$/, "") === GOVERNANCE_PATH) return { page: "governance" };
  if (pathname.replace(/\/$/, "") === SECURITY_PATH) return { page: "security" };
  if (pathname.replace(/\/$/, "") === MODELS_PATH) return { page: "models" };
  if (pathname.replace(/\/$/, "") === USAGE_PATH) return { page: "usage" };
  if (pathname.replace(/\/$/, "") === BILLING_PATH) return { page: "billing" };
  const runs = runsRouteOf(pathname);
  if (runs) return { page: "runs", runId: runs.runId };
  return { page: "members" };
}

/** Where an invite link lands, with the token in the fragment (ADR-0026). */
export const INVITE_PATH = "/invite";
