import type { AppType } from "@agora/api/client";
import {
  type AgentBody,
  AgentListResponse,
  AgentResponse,
  AgentRoomsResponse,
  MeResponse,
  ModelListResponse,
  Problem,
  type ProblemCode,
  RoomCandidatesResponse,
  RoomCreatedResponse,
  RoomEvent,
  RoomEventsResponse,
  RoomListResponse,
  RoomResponse,
  SignInPeopleResponse,
  WorkspaceResponse,
} from "@agora/contracts";
import { hc } from "hono/client";

/** Where the API answers: on the same origin as the web, under /api. */
const API_BASE = "/api";

export type ApiClientOptions = {
  /** Only tests pass it: the network faked at the edge. */
  fetch?: typeof fetch;
};

/** Typed client derived from the API routes, with no code generation. */
export function createApiClient(options: ApiClientOptions = {}) {
  return hc<AppType>(API_BASE, options.fetch ? { fetch: options.fetch } : {});
}
export type ApiClient = ReturnType<typeof createApiClient>;

/** `unauthenticated`: the API answered 401 (`unauthorized`), no valid session (never signed in, expired or signed out); the web shows the sign-in page. */
export type ApiFailure = "unreachable" | "unexpected" | "unauthenticated";
export type ApiResult<T> = { ok: true; value: T } | { ok: false; failure: ApiFailure };

type Schema<T> = { safeParse(data: unknown): { success: true; data: T } | { success: false } };

// The typed client only provides types. The status and the response format are checked here,
// with the same schemas the API uses.
async function read<T>(request: () => Promise<Response>, accepted: number, schema: Schema<T>): Promise<ApiResult<T>> {
  let res: Response;
  try {
    res = await request();
  } catch {
    return { ok: false, failure: "unreachable" };
  }
  if (res.status === 401) return { ok: false, failure: "unauthenticated" };
  if (res.status !== accepted) return { ok: false, failure: "unexpected" };
  const parsed = schema.safeParse(await res.json().catch(() => undefined));
  return parsed.success ? { ok: true, value: parsed.data } : { ok: false, failure: "unexpected" };
}

export const fetchMe = (client: ApiClient) => read(() => client.me.$get(), 200, MeResponse);

/** The Rooms the person is a member of, the most recent activity first. */
export const fetchRooms = (client: ApiClient) => read(() => client.rooms.$get(), 200, RoomListResponse);

/** Creates a Room with the person as its admin. A refusal carries the message to show. */
export async function createRoom(
  client: ApiClient,
  name: string,
): Promise<ApiResult<RoomCreatedResponse> | { ok: false; failure: "refused"; message: string }> {
  let res: Response;
  try {
    res = await client.rooms.$post({ json: { name } });
  } catch {
    return { ok: false, failure: "unreachable" };
  }
  if (res.status === 400) return refusal(res);
  return read(async () => res, 201, RoomCreatedResponse);
}

/** `not_found`: the Room does not exist, or the person is not a member of it; the API does not say which. */
export async function fetchRoom(
  client: ApiClient,
  roomId: string,
): Promise<ApiResult<RoomResponse> | { ok: false; failure: "not_found" }> {
  let res: Response;
  try {
    res = await client.rooms[":roomId"].$get({ param: { roomId } });
  } catch {
    return { ok: false, failure: "unreachable" };
  }
  // A 400 is an address that is not a Room id: for the person, the same as a Room that does not exist.
  if (res.status === 404 || res.status === 400) return { ok: false, failure: "not_found" };
  return read(async () => res, 200, RoomResponse);
}

/** A page of the log of the Room, in ascending seq: the most recent events, or those `before` or `after` a seq. */
export async function fetchRoomEvents(
  client: ApiClient,
  roomId: string,
  page: { before?: number; after?: number } = {},
): Promise<ApiResult<RoomEventsResponse> | { ok: false; failure: "not_found" }> {
  const query = Object.fromEntries(Object.entries(page).map(([key, seq]) => [key, String(seq)]));
  let res: Response;
  try {
    res = await client.rooms[":roomId"].events.$get({ param: { roomId }, query });
  } catch {
    return { ok: false, failure: "unreachable" };
  }
  if (res.status === 404) return { ok: false, failure: "not_found" };
  return read(async () => res, 200, RoomEventsResponse);
}

/** Who a message mentions, and where each mention sits in the trimmed text (#17). */
export type MessageMentions = {
  mentions: Array<{ type: "agent" | "user"; id: string }>;
  mentionSpans: Array<{ start: number; end: number; type: "agent" | "user"; id: string }>;
};

/** The mention the API refused (409 `mention_not_available`): not in the Room anymore, or archived (#17). */
export type RefusedMention = { type: "agent" | "user"; id: string };

/** The message as the API stored it: 201 when written now, 200 when a retry found it already written. */
export async function postMessage(
  client: ApiClient,
  roomId: string,
  body: { eventId: string; text: string } & Partial<MessageMentions>,
): Promise<
  | ApiResult<RoomEvent>
  | { ok: false; failure: "refused"; message: string; mention?: RefusedMention }
  | { ok: false; failure: "not_found" }
> {
  let res: Response;
  try {
    res = await client.rooms[":roomId"].messages.$post({ param: { roomId }, json: body });
  } catch {
    return { ok: false, failure: "unreachable" };
  }
  if (res.status === 404) return { ok: false, failure: "not_found" };
  if (res.status === 400) return refusal(res);
  if (res.status === 409) {
    const problem = Problem.safeParse(await res.json().catch(() => undefined));
    if (!problem.success || !problem.data.mention) return { ok: false, failure: "unexpected" };
    return {
      ok: false,
      failure: "refused",
      message: problem.data.detail ?? problem.data.title,
      mention: problem.data.mention,
    };
  }
  return read(async () => res, res.status === 200 ? 200 : 201, RoomEvent);
}

/** The person saw the Room up to `seq` (#17). A failure is left for the next one: the value only grows. */
export async function markRoomRead(client: ApiClient, roomId: string, seq: number): Promise<void> {
  await client.rooms[":roomId"].read.$post({ param: { roomId }, json: { seq } }).catch(() => undefined);
}

/**
 * The heartbeat of a realtime connection (#15). A 404 says the server no longer holds the stream, or the person lost
 * a Room (ADR-0025): `stream_gone`, and a new connection sorts out which. Nothing to do on any other failure: the next
 * beat goes 20 seconds later, and the presence lasts 45.
 */
export async function sendHeartbeat(
  client: ApiClient,
  streamId: string,
  rooms: string[],
): Promise<"kept" | "stream_gone"> {
  const res = await client.realtime.heartbeat.$post({ json: { streamId, rooms } }).catch(() => undefined);
  return res?.status === 404 ? "stream_gone" : "kept";
}

/** `typing(room_id)` (#15). A lost signal is renewed by the next one, or the state expires on the server. */
export async function sendTyping(client: ApiClient, roomId: string, typing: boolean): Promise<void> {
  await client.realtime.typing.$post({ json: { roomId, typing } }).catch(() => undefined);
}

/** A change of members the API refused (403, 404 or 409), with the message to show and the `code` to decide by. */
type MemberChangeResult =
  | ApiResult<RoomEvent>
  | { ok: false; failure: "refused"; message: string; code: ProblemCode }
  | { ok: false; failure: "not_found" };

async function memberChange(request: () => Promise<Response>): Promise<MemberChangeResult> {
  let res: Response;
  try {
    res = await request();
  } catch {
    return { ok: false, failure: "unreachable" };
  }
  if (res.status === 403 || res.status === 409) return refusal(res);
  if (res.status === 404) {
    // A 404 without a detail is the Room itself; with one, the person the change is about.
    const problem = Problem.safeParse(
      await res
        .clone()
        .json()
        .catch(() => undefined),
    );
    return problem.success && problem.data.detail ? refusal(res) : { ok: false, failure: "not_found" };
  }
  return read(async () => res, res.status === 200 ? 200 : 201, RoomEvent);
}

/** "Add people": the people of the workspace who are not in the Room, for an admin. */
export async function fetchRoomCandidates(
  client: ApiClient,
  roomId: string,
): Promise<ApiResult<RoomCandidatesResponse> | { ok: false; failure: "refused"; message: string }> {
  let res: Response;
  try {
    res = await client.rooms[":roomId"].candidates.$get({ param: { roomId } });
  } catch {
    return { ok: false, failure: "unreachable" };
  }
  if (res.status === 403 || res.status === 404) return refusal(res);
  return read(async () => res, 200, RoomCandidatesResponse);
}

/** An admin adds a person of the workspace to the Room. */
export const addRoomMember = (client: ApiClient, roomId: string, body: { eventId: string; userId: string }) =>
  memberChange(() => client.rooms[":roomId"].members.$post({ param: { roomId }, json: body }));

/** "Make admin" (`admin`) or "Remove admin role" (`member`). */
export const changeMemberRole = (
  client: ApiClient,
  roomId: string,
  userId: string,
  body: { eventId: string; role: "admin" | "member" },
) => memberChange(() => client.rooms[":roomId"].members[":userId"].$patch({ param: { roomId, userId }, json: body }));

/** "Remove from Room", or "Leave Room" when `userId` is the person's own. */
export const removeRoomMember = (client: ApiClient, roomId: string, userId: string, body: { eventId: string }) =>
  memberChange(() => client.rooms[":roomId"].members[":userId"].$delete({ param: { roomId, userId }, json: body }));

/** An admin puts an agent of the catalog in the Room (#17). */
export const addRoomAgent = (client: ApiClient, roomId: string, body: { eventId: string; agentId: string }) =>
  memberChange(() => client.rooms[":roomId"].agents.$post({ param: { roomId }, json: body }));

/** An admin takes the agent out of the Room. */
export const removeRoomAgent = (client: ApiClient, roomId: string, agentId: string, body: { eventId: string }) =>
  memberChange(() => client.rooms[":roomId"].agents[":agentId"].$delete({ param: { roomId, agentId }, json: body }));

/** The message of a refusal: the `detail` of the problem, without the field name in front, and its `code`. */
async function refusal(
  res: Response,
): Promise<
  { ok: false; failure: "refused"; message: string; code: ProblemCode } | { ok: false; failure: "unexpected" }
> {
  const problem = Problem.safeParse(await res.json().catch(() => undefined));
  if (!problem.success) return { ok: false, failure: "unexpected" };
  const message = problem.data.detail?.replace(/^\w+: /, "") ?? problem.data.title;
  return { ok: false, failure: "refused", message, code: problem.data.code };
}

/** A refusal of the API carries the message to show (`detail`, without the field name in front). */
export type CreateWorkspaceResult = ApiResult<WorkspaceResponse> | { ok: false; failure: "refused"; message: string };

export async function createWorkspace(client: ApiClient, name: string): Promise<CreateWorkspaceResult> {
  let res: Response;
  try {
    res = await client.workspaces.$post({ json: { name } });
  } catch {
    return { ok: false, failure: "unreachable" };
  }
  if (res.status === 400 || res.status === 409) return refusal(res);
  return read(async () => res, 201, WorkspaceResponse);
}

/** Ends the session on the server. */
export async function signOut(client: ApiClient): Promise<ApiResult<null>> {
  try {
    const res = await client.auth["sign-out"].$post();
    return res.ok ? { ok: true, value: null } : { ok: false, failure: "unexpected" };
  } catch {
    return { ok: false, failure: "unreachable" };
  }
}

export type SignInProvider = "google" | "microsoft";

/** The address that starts the login; the browser navigates to it and comes back to `returnTo`. */
export const signInUrl = (provider: SignInProvider, returnTo: string) =>
  `${API_BASE}/auth/sign-in/${provider}?returnTo=${encodeURIComponent(returnTo)}`;

/** The people one can sign in as without a provider. Where the API does not offer it, it answers 404 (`unexpected`). */
export const fetchSignInPeople = (client: ApiClient) =>
  read(() => client.auth.people.$get(), 200, SignInPeopleResponse);

/** The address that signs in as a person and comes back to `returnTo`. */
export const signInAsUrl = (userId: string, returnTo: string) =>
  `${API_BASE}/auth/sign-in-as/${userId}?returnTo=${encodeURIComponent(returnTo)}`;

/** The catalog of agents of the workspace (#16): every agent, archived ones included, and whether the person creates. */
export const fetchAgents = (client: ApiClient) => read(() => client.agents.$get(), 200, AgentListResponse);

/** The models an agent can use, from every provider the API knows. */
export const fetchModels = (client: ApiClient) => read(() => client.agents.models.$get(), 200, ModelListResponse);

type AgentField = keyof AgentBody;

/** A change the API refused, with the field it is about (`null` when it is about no field) and the message to show. */
export type AgentRefusal = { ok: false; failure: "refused"; field: AgentField | null; message: string };

const AGENT_FIELDS: readonly AgentField[] = ["name", "description", "instructions", "model"];

async function agentChange(
  request: () => Promise<Response>,
  accepted: 200 | 201,
): Promise<ApiResult<AgentResponse> | AgentRefusal> {
  let res: Response;
  try {
    res = await request();
  } catch {
    return { ok: false, failure: "unreachable" };
  }
  if ([400, 403, 404, 409].includes(res.status)) {
    const problem = Problem.safeParse(await res.json().catch(() => undefined));
    if (!problem.success) return { ok: false, failure: "unexpected" };
    // The field errors start with the field (`name: …`), as the API writes them for the contract and the name.
    const [, prefix, message] = /^(\w+): (.*)$/.exec(problem.data.detail ?? "") ?? [];
    const field = AGENT_FIELDS.find((known) => known === prefix);
    if (field !== undefined && message !== undefined) return { ok: false, failure: "refused", field, message };
    return { ok: false, failure: "refused", field: null, message: problem.data.detail ?? problem.data.title };
  }
  return read(async () => res, accepted, AgentResponse);
}

export const createAgent = (client: ApiClient, body: AgentBody) =>
  agentChange(() => client.agents.$post({ json: body }), 201);

export const editAgent = (client: ApiClient, agentId: string, body: AgentBody) =>
  agentChange(() => client.agents[":agentId"].$put({ param: { agentId }, json: body }), 200);

export const archiveAgent = (client: ApiClient, agentId: string) =>
  agentChange(() => client.agents[":agentId"].archive.$post({ param: { agentId } }), 200);

/** `name`: a new one, when another agent took the agent's name while it was archived. */
export const restoreAgent = (client: ApiClient, agentId: string, name?: string) =>
  agentChange(
    () => client.agents[":agentId"].restore.$post({ param: { agentId }, json: name === undefined ? {} : { name } }),
    200,
  );

/** The Rooms the agent is in that the person sees, and how many others: the confirmation of archiving it (#17). */
export const fetchAgentRooms = (client: ApiClient, agentId: string) =>
  read(() => client.agents[":agentId"].rooms.$get({ param: { agentId } }), 200, AgentRoomsResponse);
