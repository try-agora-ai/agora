import type { AppType } from "@agora/api/client";
import {
  AcceptedProposal,
  AccessLogResponse,
  AccessRequestResponse,
  ActiveCallResponse,
  AgentAccessRequestResponse,
  type AgentAssistBody,
  AgentAssistResponse,
  type AgentBody,
  type AgentCreditCapBody,
  AgentCreditCapsResponse,
  AgentKnowledgeImpactResponse,
  AgentListResponse,
  AgentResponse,
  AgentRoomsResponse,
  AgentSkillChoiceListResponse,
  AgentToolAccessResponse,
  AgentToolChoiceListResponse,
  AllRoomsResponse,
  ApprovalRuleListResponse,
  AttachmentResponse,
  BillingOverviewResponse,
  BillingPortalResponse,
  CallJoinResponse,
  CallResponse,
  CitationStatesResponse,
  CollectionAgentsResponse,
  CollectionAudienceImpactResponse,
  CollectionDigestResponse,
  CollectionGrantListResponse,
  CollectionGroupsResponse,
  CollectionListResponse,
  CollectionPeopleResponse,
  CollectionResponse,
  CollectionRoomsResponse,
  type CompanyStepBody,
  ConnectionChildListResponse,
  ConnectionDocumentListResponse,
  ConnectionListResponse,
  ConnectionRootListResponse,
  ConnectionSyncResponse,
  ConnectionUsersResponse,
  ConversationListResponse,
  ConversationResponse,
  ConversationSummary,
  CreatedRoutineResponse,
  CreatedTeamResponse,
  type CreateRoutineBody,
  CreditUsageResponse,
  CreditWarningResponse,
  DataSourceListResponse,
  DirectMessageListResponse,
  DirectMessagePeopleResponse,
  DirectMessageSummary,
  DomainListResponse,
  DomainResponse,
  type DraftRewriteStyle,
  type FeedbackBody,
  type GovernanceBody,
  GovernanceResponse,
  GroupListResponse,
  GroupRemovalImpactResponse,
  GroupResponse,
  InvitePreviewResponse,
  InviteSentResponse,
  LibraryFileListResponse,
  LibraryFileResponse,
  MemberResponse,
  MembersResponse,
  MeResponse,
  MessageSearchResponse,
  ModelListResponse,
  type ModelSettingsBody,
  ModelSettingsResponse,
  ModelSubscriptionDeviceCode,
  ModelSubscriptionPoll,
  ModelSubscriptionResponse,
  NodeListResponse,
  OnboardingResponse,
  OwnToolAccountListResponse,
  PendingToolRequestsResponse,
  type PlanChangeBody,
  PlanChangeResponse,
  type PlanCheckoutBody,
  PlanCheckoutResponse,
  type PlanStepBody,
  Problem,
  type ProblemCode,
  PushSettingsResponse,
  type PushSubscriptionBody,
  type ReactionEmoji,
  ReactionsResponse,
  ReplyRunsResponse,
  RewriteDraftResponse,
  RoomAgentEntryResponse,
  RoomAgentKnowledgeResponse,
  RoomCallResponse,
  RoomCallsResponse,
  RoomCandidatesResponse,
  RoomCollectionListResponse,
  RoomCreatedResponse,
  RoomEvent,
  RoomEventsResponse,
  RoomKnowledgeResponse,
  RoomListResponse,
  RoomMemorySettingsBody,
  RoomResponse,
  RoomToolListResponse,
  RoomToolRequestsResponse,
  RoomTurnTakingBody,
  RoomWelcomeBody,
  RoutineFiringListResponse,
  RoutineListResponse,
  RoutineResponse,
  RunsNeedingAttentionResponse,
  SignInPeopleResponse,
  type SkillAssistBody,
  SkillAssistResponse,
  type SkillBody,
  SkillListResponse,
  SkillResponse,
  SpendPauseResponse,
  type StartCallBody,
  StartConnectionResponse,
  StopRunResponse,
  type TalkAudienceBody,
  TalkAudienceResponse,
  TalkableAgentsResponse,
  TeamTemplateListResponse,
  type ToolAccessLevel,
  ToolCatalogResponse,
  ToolListResponse,
  ToolOperationChangesResponse,
  ToolRequestDecisionResponse,
  ToolResponse,
  ToolUsersResponse,
  UnapprovedWritesResponse,
  type UpdateRoutineBody,
  WaitingOnYouResponse,
  WaitlistResponse,
  WebhookTokenResponse,
  WorkSearchResponse,
  WorkspaceResponse,
  WorkspaceRunResponse,
  type WorkspaceRunsQuery,
  WorkspaceRunsResponse,
  type WorkspaceUsageQuery,
} from "@agora/contracts";
import { hc } from "hono/client";
import { readFetch } from "./read-fetch.ts";

/** Where the API answers: on the same origin as the web, under /api. */
const API_BASE = "/api";

/**
 * #298: a `fetch` that tells how much of the body went out as it goes, which `fetch` itself cannot: the upload of a
 * file shows it in percent.
 */
type ProgressFetch = (onProgress: (sent: number, total: number) => void) => typeof fetch;

export type ApiClientOptions = {
  /** Only tests pass it: the network faked at the edge. */
  fetch?: typeof fetch;
  /** Only tests pass it: the uploads faked at the edge, telling the progress the test says. */
  progressFetch?: ProgressFetch;
};

/** The headers of an XMLHttpRequest's answer, as `fetch` gives them. */
function headersOf(raw: string): Headers {
  const headers = new Headers();
  for (const line of raw.trim().split(/\r?\n/)) {
    const colon = line.indexOf(":");
    if (colon > 0) headers.append(line.slice(0, colon).trim(), line.slice(colon + 1).trim());
  }
  return headers;
}

/** The browser's XMLHttpRequest, whose `upload` tells the bytes sent, behind the shape of `fetch`. */
const xhrFetch: ProgressFetch = (onProgress) => (input, init) =>
  new Promise<Response>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(init?.method ?? "GET", input instanceof Request ? input.url : String(input));
    new Headers(init?.headers).forEach((value, name) => {
      xhr.setRequestHeader(name, value);
    });
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(event.loaded, event.total);
    };
    xhr.onload = () =>
      resolve(
        new Response(xhr.status === 204 ? null : xhr.responseText, {
          status: xhr.status,
          headers: headersOf(xhr.getAllResponseHeaders()),
        }),
      );
    // As `fetch` does: the network failing is a TypeError, which the callers read as the API unreachable.
    xhr.onerror = () => reject(new TypeError("The request failed"));
    xhr.onabort = () => reject(new TypeError("The request was aborted"));
    const body = init?.body ?? null;
    // The client sends a form here; a stream, which XMLHttpRequest cannot send, would be a change of the caller.
    if (body instanceof ReadableStream) {
      reject(new TypeError("A stream is not sent with its progress"));
      return;
    }
    xhr.send(body);
  });

// The way each client sends a file: `hc` gives a proxy where nothing else can be kept.
const progressFetches = new WeakMap<object, ProgressFetch>();

/** Typed client derived from the API routes, with no code generation. */
export function createApiClient(options: ApiClientOptions = {}) {
  const client = hc<AppType>(API_BASE, { fetch: readFetch(options.fetch ?? globalThis.fetch) });
  const plain = options.fetch;
  progressFetches.set(client, options.progressFetch ?? (plain === undefined ? xhrFetch : () => plain));
  return client;
}
export type ApiClient = ReturnType<typeof createApiClient>;

/** `unauthenticated`: the API answered 401 (`unauthorized`), no valid session (never signed in, expired or signed out); the web shows the sign-in page. */
/** #652: `library_unavailable`, a service of the Library is down, which the API says by its code. */
export type ApiFailure = "unreachable" | "unavailable" | "library_unavailable" | "unexpected" | "unauthenticated";
export type ApiResult<T> = { ok: true; value: T } | { ok: false; failure: ApiFailure };

type Schema<T> = { safeParse(data: unknown): { success: true; data: T } | { success: false } };

/** #652: whether a 503 is the API saying a service of the Library is down. */
async function libraryUnavailable(res: Response): Promise<boolean> {
  const problem = Problem.safeParse(
    await res
      .clone()
      .json()
      .catch(() => undefined),
  );
  return problem.success && problem.data.code === "library_unavailable";
}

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
  if (res.status === 503 && (await libraryUnavailable(res))) return { ok: false, failure: "library_unavailable" };
  if (res.status === 429 || res.status >= 500) return { ok: false, failure: "unavailable" };
  if (res.status !== accepted) return { ok: false, failure: "unexpected" };
  const parsed = schema.safeParse(await res.json().catch(() => undefined));
  return parsed.success ? { ok: true, value: parsed.data } : { ok: false, failure: "unexpected" };
}

export const fetchMe = (client: ApiClient, signal?: AbortSignal) =>
  read(() => client.me.$get(undefined, { init: { signal } }), 200, MeResponse);

/**
 * A Room of the person's list in Work. #310: `access: "suspended"` is one they lost access to (#3, P5), listed as
 * "No access" with its name alone; it is never mentioned.
 */
export type ListedRoom = {
  id: string;
  name: string;
  mentioned: boolean;
  pendingApprovals?: number;
  agentWorking?: boolean;
  access: "member" | "suspended";
};

/**
 * The Rooms the person is a member of, active or suspended (#304), the most recent activity first; #439, not archived.
 * #441: `archived`, only the archived ones, for the filter "Archived".
 */
export async function fetchRooms(
  client: ApiClient,
  signal?: AbortSignal,
  query: { archived?: "true" } = {},
): Promise<ApiResult<{ rooms: ListedRoom[] }>> {
  const result = await read(() => client.rooms.$get({ query }, { init: { signal } }), 200, RoomListResponse);
  if (!result.ok) return result;
  const rooms = result.value.rooms.map((room) => ({
    id: room.id,
    name: room.name,
    mentioned: room.access === "member" && room.mentioned,
    pendingApprovals: room.access === "member" ? room.pendingApprovals : 0,
    agentWorking: room.access === "member" && room.agentWorking,
    access: room.access,
  }));
  return { ok: true, value: { rooms } };
}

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
  signal?: AbortSignal,
): Promise<ApiResult<RoomResponse> | { ok: false; failure: "not_found" }> {
  let res: Response;
  try {
    res = await client.rooms[":roomId"].$get({ param: { roomId } }, { init: { signal } });
  } catch {
    return { ok: false, failure: "unreachable" };
  }
  // A 400 is an address that is not a Room id: for the person, the same as a Room that does not exist.
  if (res.status === 404 || res.status === 400) return { ok: false, failure: "not_found" };
  return read(async () => res, 200, RoomResponse);
}

/** ADR-0086: a page of the person's conversations, the most recent first; `before` is the cursor of the next page. */
export const fetchConversations = (client: ApiClient, before: string | undefined, signal?: AbortSignal) =>
  read(() => client.conversations.$get({ query: { before } }, { init: { signal } }), 200, ConversationListResponse);

/**
 * ADR-0086: one conversation of the person. `not_found`: it does not exist, it is not theirs or it is a Room; the API
 * does not say which.
 */
export async function fetchConversation(
  client: ApiClient,
  conversationId: string,
  signal?: AbortSignal,
): Promise<ApiResult<ConversationResponse> | { ok: false; failure: "not_found" }> {
  let res: Response;
  try {
    res = await client.conversations[":conversationId"].$get({ param: { conversationId } }, { init: { signal } });
  } catch {
    return { ok: false, failure: "unreachable" };
  }
  // A 400 is an address that is not a conversation's id: for the person, the same as one that does not exist.
  if (res.status === 404 || res.status === 400) return { ok: false, failure: "not_found" };
  return read(async () => res, 200, ConversationResponse);
}

/** ADR-0086: a new conversation of the person, with its title when it has one. */
export const createConversation = (client: ApiClient, title: string | undefined) =>
  read(() => client.conversations.$post({ json: { title } }), 201, ConversationSummary);

/** ADR-0169: a new conversation of the person with an agent of the catalog, who answers it in place of Metis. */
export const startAgentConversation = (client: ApiClient, agentId: string, title: string | undefined) =>
  read(() => client.conversations.$post({ json: { title, agentId } }), 201, ConversationSummary);

/** ADR-0169: the agents the person may open a conversation with, by name. */
export const fetchTalkableAgents = (client: ApiClient, signal?: AbortSignal) =>
  read(() => client.conversations.agents.$get(undefined, { init: { signal } }), 200, TalkableAgentsResponse);

/** ADR-0086: the owner gives the conversation a title. A refusal carries the message to show. */
export async function renameConversation(
  client: ApiClient,
  conversationId: string,
  title: string,
): Promise<
  | ApiResult<ConversationSummary>
  | { ok: false; failure: "refused"; message: string }
  | { ok: false; failure: "not_found" }
> {
  let res: Response;
  try {
    res = await client.conversations[":conversationId"].$patch({ param: { conversationId }, json: { title } });
  } catch {
    return { ok: false, failure: "unreachable" };
  }
  if (res.status === 400) return refusal(res);
  if (res.status === 404) return { ok: false, failure: "not_found" };
  return read(async () => res, 200, ConversationSummary);
}

/** ADR-0086 (D3): the owner deletes the conversation. One already gone reads as `not_found`. */
export async function deleteConversation(
  client: ApiClient,
  conversationId: string,
): Promise<ApiResult<null> | { ok: false; failure: "not_found" }> {
  let res: Response;
  try {
    res = await client.conversations[":conversationId"].$delete({ param: { conversationId } });
  } catch {
    return { ok: false, failure: "unreachable" };
  }
  if (res.status === 204) return { ok: true, value: null };
  if (res.status === 404) return { ok: false, failure: "not_found" };
  if (res.status === 401) return { ok: false, failure: "unauthenticated" };
  return { ok: false, failure: res.status >= 500 ? "unavailable" : "unexpected" };
}

/**
 * The runs of the Room that stopped at a limit or failed and whose line nobody dismissed (#20), for the Room to show
 * also those older than the page of the log it opened with.
 */
export const fetchRunsNeedingAttention = (client: ApiClient, roomId: string, signal?: AbortSignal) =>
  read(
    () => client.rooms[":roomId"].runs.attention.$get({ param: { roomId } }, { init: { signal } }),
    200,
    RunsNeedingAttentionResponse,
  );

/**
 * Who asked for a run, or an admin of the Room, dismisses its line for everyone (#20). True when the line is gone:
 * dismissed now or before (204), or the run is no longer there to show (404, 409).
 */
export async function dismissRun(client: ApiClient, roomId: string, runId: string, eventId: string): Promise<boolean> {
  const res = await client.rooms[":roomId"].runs[":runId"].dismiss
    .$post({ param: { roomId, runId }, json: { eventId } })
    .catch(() => undefined);
  return res?.status === 204 || res?.status === 404 || res?.status === 409;
}

/** Stop an active run or remove its queued request; the log confirms when a working run finishes stopping. */
export async function stopRoomRun(client: ApiClient, roomId: string, runId: string, eventId: string) {
  let res: Response;
  try {
    res = await client.rooms[":roomId"].runs[":runId"].stop.$post({ param: { roomId, runId }, json: { eventId } });
  } catch {
    return { ok: false as const, failure: "unreachable" as const };
  }
  if ([403, 404, 409].includes(res.status)) return refusedWithCode(res);
  return read(async () => res, res.status === 202 ? 202 : 200, StopRunResponse);
}

/**
 * "Try again" (#233): who asked for a run that failed or stopped, or an admin of the Room, launches it again for the
 * same message. True when the line is gone: the run is launched again, now or by an earlier click (201, 200), or
 * there is nothing left to try again (404, 409).
 */
export async function retryRun(client: ApiClient, roomId: string, runId: string): Promise<boolean> {
  const res = await client.rooms[":roomId"].runs[":runId"].retry
    .$post({ param: { roomId, runId } })
    .catch(() => undefined);
  return res?.status === 201 || res?.status === 200 || res?.status === 404 || res?.status === 409;
}

/** A page of the log of the Room, in ascending seq: the most recent events, or those `before` or `after` a seq. */
export async function fetchRoomEvents(
  client: ApiClient,
  roomId: string,
  page: { before?: number; after?: number; limit?: number } = {},
  signal?: AbortSignal,
): Promise<ApiResult<RoomEventsResponse> | { ok: false; failure: "not_found" }> {
  const query = Object.fromEntries(Object.entries(page).map(([key, seq]) => [key, String(seq)]));
  let res: Response;
  try {
    res = await client.rooms[":roomId"].events.$get({ param: { roomId }, query }, { init: { signal } });
  } catch {
    return { ok: false, failure: "unreachable" };
  }
  if (res.status === 404) return { ok: false, failure: "not_found" };
  return read(async () => res, 200, RoomEventsResponse);
}

/**
 * Who a message mentions, and where each mention sits in the trimmed text (#17); #709: and the files it goes with,
 * already sent to the Room.
 */
export type MessageParts = {
  mentions: Array<{ type: "agent" | "user"; id: string }>;
  mentionSpans: Array<{ start: number; end: number; type: "agent" | "user"; id: string }>;
  attachments?: AttachmentResponse[];
};

/** The mention the API refused (409 `mention_not_available`): not in the Room anymore, or archived (#17). */
export type RefusedMention = { type: "agent" | "user"; id: string };

/** The message as the API stored it: 201 when written now, 200 when a retry found it already written. */
export async function postMessage(
  client: ApiClient,
  roomId: string,
  { attachments, ...body }: { eventId: string; text: string; openedAtSeq?: number } & Partial<MessageParts>,
): Promise<
  | ApiResult<RoomEvent>
  | {
      ok: false;
      failure: "refused";
      message: string;
      mention?: RefusedMention;
      code?: ProblemCode;
      queueLimit?: number;
    }
  | { ok: false; failure: "not_found" | "suspended_since_opened" }
> {
  let res: Response;
  try {
    const json = attachments?.length ? { ...body, attachments: attachments.map((attachment) => attachment.id) } : body;
    res = await client.rooms[":roomId"].messages.$post({ param: { roomId }, json });
  } catch {
    return { ok: false, failure: "unreachable" };
  }
  if (res.status === 404) return { ok: false, failure: "not_found" };
  if (res.status === 400) return refusal(res);
  if (res.status === 409) {
    const problem = Problem.safeParse(await res.json().catch(() => undefined));
    if (problem.success && problem.data.code === "suspended_since_opened") {
      return { ok: false, failure: "suspended_since_opened" };
    }
    // #441: nor does an archived Room; the Room keeps the text for the person.
    if (
      !problem.success ||
      (!problem.data.mention && !["too_many_agents", "room_archived"].includes(problem.data.code))
    )
      return { ok: false, failure: "unexpected" };
    return {
      ok: false,
      failure: "refused",
      message: problem.data.detail ?? problem.data.title,
      ...(problem.data.mention && { mention: problem.data.mention }),
      code: problem.data.code,
      ...(problem.data.queueLimit !== undefined && { queueLimit: problem.data.queueLimit }),
    };
  }
  return read(async () => res, res.status === 200 ? 200 : 201, RoomEvent);
}

/**
 * #709: a file sent to the Room before the message that goes with it. `refused` carries what to do, as the API said it:
 * a file too large, of a type it does not take, with a name too long, past the plan's storage limit (ADR-0159), or a
 * Room the person cannot write in.
 */
export async function uploadAttachment(
  client: ApiClient,
  roomId: string,
  file: File,
): Promise<ApiResult<AttachmentResponse> | { ok: false; failure: "refused"; message: string }> {
  let res: Response;
  try {
    res = await client.rooms[":roomId"].attachments.$post({ param: { roomId }, form: { file } });
  } catch {
    return { ok: false, failure: "unreachable" };
  }
  if ([400, 402, 403, 409, 413, 415].includes(res.status)) {
    const problem = Problem.safeParse(await res.json().catch(() => undefined));
    const detail = problem.success ? (problem.data.detail ?? problem.data.title) : "This file was not sent.";
    // The API names the form's field first ("file: …"); the composer says it of the file.
    return { ok: false, failure: "refused", message: detail.replace(/^file: /, "") };
  }
  return read(async () => res, 201, AttachmentResponse);
}

/**
 * #709 (d), ADR-0084: the draft rewritten by the workspace's model, in `style`, for the person to take or leave. A limit
 * reached, a model that cannot answer now, or a Room the person cannot write in is a refusal with what the API said.
 */
export async function rewriteDraft(
  client: ApiClient,
  roomId: string,
  text: string,
  style: DraftRewriteStyle,
): Promise<ApiResult<RewriteDraftResponse> | { ok: false; failure: "refused"; message: string }> {
  let res: Response;
  try {
    res = await client.rooms[":roomId"]["draft-rewrites"].$post({ param: { roomId }, json: { text, style } });
  } catch {
    return { ok: false, failure: "unreachable" };
  }
  if ([400, 403, 409, 429, 503].includes(res.status)) {
    return refusal(res);
  }
  return read(async () => res, 200, RewriteDraftResponse);
}

/**
 * #1232: whether the Agora team takes feedback here. The API answers 404 without the team's address; anything but its
 * 200 offers nothing, as the menu item is a courtesy.
 */
export async function fetchFeedbackAvailable(client: ApiClient, signal?: AbortSignal): Promise<boolean> {
  try {
    return (await client.feedback.$get(undefined, { init: { signal } })).status === 200;
  } catch {
    return false;
  }
}

/**
 * #1232: sends the person's feedback to the Agora team. Too many in an hour, a text the contract refuses, or an email
 * that did not leave is a refusal with what the API said.
 */
export async function sendFeedback(
  client: ApiClient,
  body: FeedbackBody,
): Promise<{ ok: true } | { ok: false; failure: ApiFailure } | { ok: false; failure: "refused"; message: string }> {
  let res: Response;
  try {
    res = await client.feedback.$post({ json: body });
  } catch {
    return { ok: false, failure: "unreachable" };
  }
  if (res.status === 204) return { ok: true };
  if ([400, 429, 503].includes(res.status)) return refusal(res);
  if (res.status === 401) return { ok: false, failure: "unauthenticated" };
  return { ok: false, failure: "unexpected" };
}

/** What Metis answered, or the sentence to show when it could not (asked too often, unavailable, too long). */
export type AssistResult<T> = ApiResult<T> | { ok: false; failure: "refused"; message: string };

async function assist<T>(post: () => Promise<Response>, schema: Schema<T>): Promise<AssistResult<T>> {
  let res: Response;
  try {
    res = await post();
  } catch {
    return { ok: false, failure: "unreachable" };
  }
  if ([400, 429, 503].includes(res.status)) return refusal(res);
  return read(async () => res, 200, schema);
}

/** #762 (ADR-0083): asks Metis about the agent in the editor, with the conversation of its tab. */
export const assistAgent = (client: ApiClient, body: AgentAssistBody) =>
  assist(() => client.agents.assist.$post({ json: body }), AgentAssistResponse);

/** #764 (ADR-0083): asks Metis about the Skill in the editor, with the conversation of its tab. */
export const assistSkill = (client: ApiClient, body: SkillAssistBody) =>
  assist(() => client.library.skills.assist.$post({ json: body }), SkillAssistResponse);

/**
 * The person saw the Room up to `seq` (#17). `true` once the API took it, or answered that the Room is not theirs
 * (nothing left to tell); `false` when it must be sent again.
 */
export async function markRoomRead(
  client: ApiClient,
  roomId: string,
  seq: number,
  keepalive = false,
): Promise<boolean> {
  const res = await client.rooms[":roomId"].read
    .$post({ param: { roomId }, json: { seq } }, { init: { keepalive } })
    .catch(() => undefined);
  return res?.status === 204 || res?.status === 404;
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

/**
 * What a refusal names, for the screen to show it (#309): the Collections a person lacks to join the Room
 * (`missing_access`), or the members who lack a Collection being linked (`members_without_access`).
 */
type RefusalDetails = {
  collections?: { collectionId: string; name: string }[];
  userIds?: string[];
  /** #756 (ADR-0082): the Collections of the refusal the person cannot read, counted only. */
  hiddenCollectionCount?: number;
};

/** A change to the Room (its members, its name) the API refused (403, 404 or 409), with the message and the `code`. */
export type RoomChangeResult =
  | ApiResult<RoomEvent>
  | ({ ok: false; failure: "refused"; message: string; code: ProblemCode } & RefusalDetails)
  | { ok: false; failure: "not_found" };

async function roomChange(request: () => Promise<Response>): Promise<RoomChangeResult> {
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
  signal?: AbortSignal,
): Promise<ApiResult<RoomCandidatesResponse> | { ok: false; failure: "refused"; message: string }> {
  let res: Response;
  try {
    res = await client.rooms[":roomId"].candidates.$get({ param: { roomId } }, { init: { signal } });
  } catch {
    return { ok: false, failure: "unreachable" };
  }
  if (res.status === 403 || res.status === 404) return refusal(res);
  return read(async () => res, 200, RoomCandidatesResponse);
}

/** An admin adds a person of the workspace to the Room. */
export const addRoomMember = (client: ApiClient, roomId: string, body: { eventId: string; userId: string }) =>
  roomChange(() => client.rooms[":roomId"].members.$post({ param: { roomId }, json: body }));

/**
 * "Request access" (#303, #309): an admin of the Room asks the Owners, by email, for a person's access to the
 * Collections the Room requires, or (#959, with `agentId`) to those of the agent the member does not read. A resend
 * of the same `eventId` answers 200 and emails nobody again.
 */
export async function requestRoomAccess(
  client: ApiClient,
  roomId: string,
  body: { eventId: string; userId: string; agentId?: string },
): Promise<ApiResult<AccessRequestResponse> | Refused> {
  let res: Response;
  try {
    res = await client.rooms[":roomId"]["access-requests"].$post({ param: { roomId }, json: body });
  } catch {
    return { ok: false, failure: "unreachable" };
  }
  // #968: past the hourly limit too, the API's message says to wait.
  if ([403, 404, 409, 429].includes(res.status)) return refusedWithCode(res);
  return read(async () => res, res.status === 200 ? 200 : 201, AccessRequestResponse);
}

/**
 * #756 (ADR-0082): a person asks the Owners, for themself, for the access to the Collections of the agent they do not
 * read. The answer only counts them; a resend of the same `eventId` answers 200 and emails nobody again.
 */
export async function requestAgentAccess(
  client: ApiClient,
  agentId: string,
  body: { eventId: string },
): Promise<ApiResult<AgentAccessRequestResponse> | Refused> {
  let res: Response;
  try {
    res = await client.agents[":agentId"]["access-requests"].$post({ param: { agentId }, json: body });
  } catch {
    return { ok: false, failure: "unreachable" };
  }
  if ([404, 409, 429].includes(res.status)) return refusedWithCode(res);
  return read(async () => res, res.status === 200 ? 200 : 201, AgentAccessRequestResponse);
}

/** "Join Room" (#21): an Owner who reads the Room adds themself as a member. */
export const joinRoom = (client: ApiClient, roomId: string, body: { eventId: string }) =>
  roomChange(() => client.rooms[":roomId"].join.$post({ param: { roomId }, json: body }));

/** The Collections the Room's agents search (#248), for whoever reads the Room. */
/** #285: what the citations of the agents' replies at `seqs` are now (at most 50), read apart from the log. */
export const fetchCitationStates = (client: ApiClient, roomId: string, seqs: number[], signal?: AbortSignal) =>
  read(
    () =>
      client.rooms[":roomId"].citations.$get(
        { param: { roomId }, query: { seqs: seqs.join(",") } },
        { init: { signal } },
      ),
    200,
    CitationStatesResponse,
  );

/** #666: the run behind each agent's reply among `seqs`, for the header of the reply. */
export const fetchReplyRuns = (client: ApiClient, roomId: string, seqs: number[], signal?: AbortSignal) =>
  read(
    () =>
      client.rooms[":roomId"].replies.$get(
        { param: { roomId }, query: { seqs: seqs.join(",") } },
        { init: { signal } },
      ),
    200,
    ReplyRunsResponse,
  );

export const fetchRoomCollections = (client: ApiClient, roomId: string, signal?: AbortSignal) =>
  read(
    () => client.rooms[":roomId"].collections.$get({ param: { roomId } }, { init: { signal } }),
    200,
    RoomCollectionListResponse,
  );

/** #758 (ADR-0082): which agents brought each of the Room's Collections, and what the Room requires, P9 included. */
export const fetchRoomKnowledge = (client: ApiClient, roomId: string, signal?: AbortSignal) =>
  read(
    () => client.rooms[":roomId"].knowledge.$get({ param: { roomId } }, { init: { signal } }),
    200,
    RoomKnowledgeResponse,
  );

/** ADR-0082: current access explains suspended agents independently of the Room's older events. */
export const fetchRoomAgentKnowledge = (client: ApiClient, roomId: string, signal?: AbortSignal) =>
  read(
    () => client.rooms[":roomId"]["agent-knowledge"].$get({ param: { roomId } }, { init: { signal } }),
    200,
    RoomAgentKnowledgeResponse,
  );

/** #945: before an admin adds the agent, who in the Room does not read what it knows. */
export const fetchRoomAgentEntry = (client: ApiClient, roomId: string, agentId: string) =>
  read(
    () => client.rooms[":roomId"].agents[":agentId"].entry.$get({ param: { roomId, agentId } }),
    200,
    RoomAgentEntryResponse,
  );

/** #422: the Tools of the Room's agents, for the read-only Tools section of Room settings. */
export const fetchRoomTools = (client: ApiClient, roomId: string, signal?: AbortSignal) =>
  read(
    () => client.rooms[":roomId"].tools.$get({ param: { roomId } }, { init: { signal } }),
    200,
    RoomToolListResponse,
  );

/** #651: the search of Work, in the Rooms the person reads. */
export const fetchWorkSearch = (client: ApiClient, q: string, signal?: AbortSignal) =>
  read(() => client.rooms.search.$get({ query: { q } }, { init: { signal } }), 200, WorkSearchResponse);

/** ADR-0125: the search page, the messages that match in the Rooms the person reads, with the query's filters. */
export const fetchMessageSearch = (client: ApiClient, q: string, signal?: AbortSignal) =>
  read(() => client.search.messages.$get({ query: { q } }, { init: { signal } }), 200, MessageSearchResponse);

/** ADR-0126: "Waiting on you", and the count of its badge. */
export const fetchWaiting = (client: ApiClient, signal?: AbortSignal) =>
  read(() => client.waiting.$get(undefined, { init: { signal } }), 200, WaitingOnYouResponse);

/** ADR-0124: whether the server sends browser notifications, with the key to subscribe. */
export const fetchPushSettings = (client: ApiClient, signal?: AbortSignal) =>
  read(() => client.push.$get(undefined, { init: { signal } }), 200, PushSettingsResponse);

/** ADR-0124: keeps this browser's subscription; whether the API took it. */
export async function savePushSubscription(client: ApiClient, body: PushSubscriptionBody): Promise<boolean> {
  const res = await client.push.subscriptions.$post({ json: body }).catch(() => undefined);
  return res?.status === 204;
}

/** ADR-0124: forgets this browser's subscription; whether the API answered. */
export async function removePushSubscription(client: ApiClient, endpoint: string): Promise<boolean> {
  const res = await client.push.subscriptions.$delete({ json: { endpoint } }).catch(() => undefined);
  return res?.status === 204;
}

/** Manage → All rooms (#21): every Room of the workspace. `refused` for anyone who is not an Owner. */
export async function fetchAllRooms(
  client: ApiClient,
  signal?: AbortSignal,
): Promise<ApiResult<AllRoomsResponse> | { ok: false; failure: "refused"; message: string }> {
  let res: Response;
  try {
    res = await client.rooms.all.$get(undefined, { init: { signal } });
  } catch {
    return { ok: false, failure: "unreachable" };
  }
  if (res.status === 403) return refusal(res);
  return read(async () => res, 200, AllRoomsResponse);
}

/** Manage → All rooms → Access log (#21), optionally of one Room or one Owner. `refused` for anyone else. */
export async function fetchAccessLog(
  client: ApiClient,
  filter: { roomId?: string; userId?: string },
  signal?: AbortSignal,
): Promise<ApiResult<AccessLogResponse> | { ok: false; failure: "refused"; message: string }> {
  let res: Response;
  try {
    res = await client.rooms["access-log"].$get({ query: filter }, { init: { signal } });
  } catch {
    return { ok: false, failure: "unreachable" };
  }
  if (res.status === 403) return refusal(res);
  return read(async () => res, 200, AccessLogResponse);
}

/** Manage → Runs (#22): a page of the workspace's runs, filtered, with the total. `refused` for anyone else. */
export async function fetchWorkspaceRuns(
  client: ApiClient,
  query: Omit<WorkspaceRunsQuery, "limit">,
  signal?: AbortSignal,
): Promise<ApiResult<WorkspaceRunsResponse> | { ok: false; failure: "refused"; message: string }> {
  let res: Response;
  try {
    res = await client.runs.$get({ query }, { init: { signal } });
  } catch {
    return { ok: false, failure: "unreachable" };
  }
  if (res.status === 403) return refusal(res);
  return read(async () => res, 200, WorkspaceRunsResponse);
}

/**
 * #1340: Manage → Usage in credits, what the workspace's uses of a period cost; with the dollars and the profile by
 * model for an Owner only. The API answers 404 to anyone but an Owner or a Manager.
 */
export const fetchCreditUsage = (client: ApiClient, query: WorkspaceUsageQuery, signal?: AbortSignal) =>
  read(() => client.usage.credits.$get({ query }, { init: { signal } }), 200, CreditUsageResponse);

/** #1340: Manage → Billing, the workspace's plan, credits and storage; the API answers 404 to anyone but an Owner. */
export const fetchBillingOverview = (client: ApiClient, signal?: AbortSignal) =>
  read(() => client.billing.$get({}, { init: { signal } }), 200, BillingOverviewResponse);

/**
 * #1351 (ADR-0160): the share of the cycle's credits the workspace used, for the band; the API answers 404 to anyone
 * but an Owner or a Manager.
 */
export const fetchCreditWarning = (client: ApiClient, signal?: AbortSignal) =>
  read(() => client.billing.warning.$get({}, { init: { signal } }), 200, CreditWarningResponse);

/** #1369 (ADR-0164): each agent's credit caps and what it spent; the API answers 404 to anyone but an Owner. */
export const fetchAgentCreditCaps = (client: ApiClient, signal?: AbortSignal) =>
  read(() => client.billing["agent-caps"].$get({}, { init: { signal } }), 200, AgentCreditCapsResponse);

/** #1369 (ADR-0164): sets an agent's credit caps; an agent gone, or a person who is not an Owner, is refused. */
export const saveAgentCreditCap = (client: ApiClient, agentId: string, cap: AgentCreditCapBody) =>
  act(() => client.billing["agent-caps"][":agentId"].$put({ param: { agentId }, json: cap }), noContent);

/** #1370 (ADR-0165): whether the Routines are paused because the workspace spent fast; only an Owner reads it. */
export const fetchSpendPause = (client: ApiClient, signal?: AbortSignal) =>
  read(() => client.billing["spend-pause"].$get({}, { init: { signal } }), 200, SpendPauseResponse);

/** #1370 (ADR-0165): an Owner resumes the Routines; anyone else is refused. */
export const releaseSpendPause = (client: ApiClient) =>
  act(() => client.billing["spend-pause"].release.$post(), noContent);

/**
 * ADR-0150: the payment provider's checkout of a paid plan, where the browser goes next. #1412 (ADR-0172): it comes back
 * to Billing, or to the end of the first run.
 */
export const startPlanCheckout = (
  client: ApiClient,
  plan: PlanCheckoutBody["plan"],
  returnTo: NonNullable<PlanCheckoutBody["returnTo"]> = "billing",
) => act(() => client.billing.checkout.$post({ json: { plan, returnTo } }), answer([200], PlanCheckoutResponse));

/** ADR-0152: the payment provider's portal; `subscription_required` for a workspace that never checked out. */
export const openBillingPortal = (client: ApiClient) =>
  act(() => client.billing.portal.$post(), answer([200], BillingPortalResponse));

/** ADR-0152: moves the subscription to another paid plan: now when larger, at the renewal when smaller. */
export const changeBillingPlan = (client: ApiClient, plan: PlanChangeBody["plan"]) =>
  act(() => client.billing.plan.$post({ json: { plan } }), answer([200], PlanChangeResponse));

/**
 * #311: a run of Manage → Runs with the gate's decisions and the checker's verdict. A run that is not there, or that
 * the person may not see, is `unexpected`, as any failure: Manage → Runs only lists the runs an Owner sees.
 */
export const fetchWorkspaceRun = (client: ApiClient, runId: string, signal?: AbortSignal) =>
  read(() => client.runs[":runId"].$get({ param: { runId } }, { init: { signal } }), 200, WorkspaceRunResponse);

/** "Make admin" (`admin`) or "Remove admin role" (`member`). */
export const changeMemberRole = (
  client: ApiClient,
  roomId: string,
  userId: string,
  body: { eventId: string; role: "admin" | "member" },
) => roomChange(() => client.rooms[":roomId"].members[":userId"].$patch({ param: { roomId, userId }, json: body }));

/** "Remove from Room", or "Leave Room" when `userId` is the person's own. */
export const removeRoomMember = (client: ApiClient, roomId: string, userId: string, body: { eventId: string }) =>
  roomChange(() => client.rooms[":roomId"].members[":userId"].$delete({ param: { roomId, userId }, json: body }));

/** An admin renames the Room (#115); a refusal, the name included, carries the message to show. */
export async function renameRoom(
  client: ApiClient,
  roomId: string,
  body: { eventId: string; name: string },
): Promise<RoomChangeResult> {
  let res: Response;
  try {
    res = await client.rooms[":roomId"].$patch({ param: { roomId }, json: body });
  } catch {
    return { ok: false, failure: "unreachable" };
  }
  if (res.status === 400) return refusal(res);
  return roomChange(async () => res);
}

/** #441: an admin of the Room, or an Owner from All rooms, archives it; read-only from then on (#439). */
export const archiveRoom = (client: ApiClient, roomId: string, body: { eventId: string }) =>
  roomChange(() => client.rooms[":roomId"].archive.$post({ param: { roomId }, json: body }));

/** #441: an admin of the Room restores it, open to writing again. */
export const restoreRoom = (client: ApiClient, roomId: string, body: { eventId: string }) =>
  roomChange(() => client.rooms[":roomId"].restore.$post({ param: { roomId }, json: body }));

/** An admin puts an agent of the catalog in the Room (#17). */
export const addRoomAgent = (client: ApiClient, roomId: string, body: { eventId: string; agentId: string }) =>
  roomChange(() => client.rooms[":roomId"].agents.$post({ param: { roomId }, json: body }));

/** An admin takes the agent out of the Room. */
export const removeRoomAgent = (client: ApiClient, roomId: string, agentId: string, body: { eventId: string }) =>
  roomChange(() => client.rooms[":roomId"].agents[":agentId"].$delete({ param: { roomId, agentId }, json: body }));

/** The message of a refusal: the `detail` of the problem, without the field name in front, and its `code`. */
async function refusal(
  res: Response,
): Promise<
  | ({ ok: false; failure: "refused"; message: string; code: ProblemCode } & RefusalDetails)
  | { ok: false; failure: "unexpected" }
> {
  const problem = Problem.safeParse(await res.json().catch(() => undefined));
  if (!problem.success) return { ok: false, failure: "unexpected" };
  const message = problem.data.detail?.replace(/^\w+: /, "") ?? problem.data.title;
  const { collections, userIds, hiddenCollectionCount } = problem.data;
  return {
    ok: false,
    failure: "refused",
    message,
    code: problem.data.code,
    ...(collections && { collections }),
    ...(userIds && { userIds }),
    ...(hiddenCollectionCount && { hiddenCollectionCount }),
  };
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
  // #1074: 403, sign-up by invitation refused it after /me allowed it (the invite was revoked meanwhile). #1413: 429,
  // a daily limit of open sign-up.
  if (res.status === 400 || res.status === 403 || res.status === 409 || res.status === 429) return refusal(res);
  return read(async () => res, 201, WorkspaceResponse);
}

/** #1413 (ADR-0173): a person a member invited joins that workspace without the invite's link. */
export async function joinInvitedWorkspace(client: ApiClient, workspaceId: string): Promise<CreateWorkspaceResult> {
  let res: Response;
  try {
    res = await client.me.join.$post({ json: { workspaceId } });
  } catch {
    return { ok: false, failure: "unreachable" };
  }
  if (res.status === 403 || res.status === 404 || res.status === 409) return refusal(res);
  return read(async () => res, 200, WorkspaceResponse);
}

/** #1074 (ADR-0127): a person without a sign-up invite asks for one. */
export const joinWaitlist = (client: ApiClient) => read(() => client.me.waitlist.$post(), 200, WaitlistResponse);

/** A refusal of the API, by `code` (the web decides by it, ADR-0011), with the message to show. */
export type Refused = { ok: false; failure: "refused"; code: Problem["code"]; message: string };

/** Like `refusal`, keeping the problem's `code` for a screen that shows something different for each. */
const refusedWithCode = async (res: Response) => refusalOf(await res.json().catch(() => undefined));

function refusalOf(body: unknown): Refused | { ok: false; failure: "unexpected" } {
  const problem = Problem.safeParse(body);
  if (!problem.success) return { ok: false, failure: "unexpected" };
  return { ok: false, failure: "refused", code: problem.data.code, message: problem.data.detail ?? problem.data.title };
}

/** Sends the request; a 403, 404, 409 or 410 is a refusal with its code, any other answer goes to `then`. */
async function act<T>(
  request: () => Promise<Response>,
  then: (res: Response) => Promise<ApiResult<T> | Refused>,
): Promise<ApiResult<T> | Refused> {
  let res: Response;
  try {
    res = await request();
  } catch {
    return { ok: false, failure: "unreachable" };
  }
  if ([403, 404, 409, 410].includes(res.status)) return refusedWithCode(res);
  return then(res);
}

/** The answer of `act` read by `schema`, when its status is one of `accepted`. */
const answer =
  <T>(accepted: number[], schema: Schema<T>) =>
  (res: Response) =>
    read(async () => res, accepted.includes(res.status) ? res.status : (accepted[0] ?? 0), schema);

/** An answer of `act` with no body. */
const noContent = async (res: Response): Promise<ApiResult<null>> => {
  if (res.status === 401) return { ok: false, failure: "unauthenticated" };
  return res.status === 204 ? { ok: true, value: null } : { ok: false, failure: "unexpected" };
};

/** #1043: the Room's call in progress, inside it or in an external meeting, `null` when there is none. */
export const fetchActiveCall = (client: ApiClient, roomId: string, signal?: AbortSignal) =>
  read(
    // #1294: with the people in the call, which a tab with an earlier bundle does not ask for.
    () =>
      client.rooms[":roomId"].calls.active.$get(
        { param: { roomId }, query: { include: "people" } },
        { init: { signal } },
      ),
    200,
    ActiveCallResponse,
  );

/** #1043: the Room's calls for its Meetings, the newest first. */
export const fetchRoomCalls = (client: ApiClient, roomId: string, signal?: AbortSignal) =>
  read(() => client.rooms[":roomId"].calls.$get({ param: { roomId } }, { init: { signal } }), 200, RoomCallsResponse);

/** #1043: one call's page in Meetings: its transcript and its summary. */
export const fetchRoomCall = (client: ApiClient, roomId: string, callId: string, signal?: AbortSignal) =>
  read(
    () => client.rooms[":roomId"].calls[":callId"].$get({ param: { roomId, callId } }, { init: { signal } }),
    200,
    RoomCallResponse,
  );

/**
 * #1043, #1215: "Start call". A 503 is a refusal only when the API says this server has no calls
 * (`calls_unavailable`); any other 503 is the API unavailable, as for every call.
 */
export const startRoomCall = (client: ApiClient, roomId: string, body: StartCallBody) =>
  act(
    () => client.rooms[":roomId"].calls.$post({ param: { roomId }, json: body }),
    async (res) => {
      if (res.status === 503) {
        const refused = refusalOf(
          await res
            .clone()
            .json()
            .catch(() => undefined),
        );
        if (refused.failure === "refused" && refused.code === "calls_unavailable") return refused;
      }
      return answer([201], CallResponse)(res);
    },
  );

/**
 * #1215 (ADR-0138): "Join call": where the call's audio is and a short token that lets this person in, as themselves.
 * A 404 is a refusal: the call is no longer there, or it is in an external meeting, which has no audio here.
 */
export const joinRoomCall = (client: ApiClient, roomId: string) =>
  act(() => client.rooms[":roomId"].call.join.$post({ param: { roomId } }), answer([200], CallJoinResponse));

/** #1043: "End call": every agent leaves the meeting; answers the call, ended. */
export const endRoomCall = (client: ApiClient, roomId: string, callId: string) =>
  act(
    () => client.rooms[":roomId"].calls[":callId"].$delete({ param: { roomId, callId } }),
    answer([200], CallResponse),
  );

/** #1328: an admin switches how the Room's agents join the conversation uncalled; answers the switch as saved. */
export const saveRoomTurnTaking = (client: ApiClient, roomId: string, turnTaking: RoomTurnTakingBody["turnTaking"]) =>
  act(
    () => client.rooms[":roomId"]["turn-taking"].$put({ param: { roomId }, json: { turnTaking } }),
    answer([200], RoomTurnTakingBody),
  );

/** #1411: an admin of a team Room switches whether its lead agent welcomes new members; answers the switch as saved. */
export const saveRoomWelcome = (client: ApiClient, roomId: string, welcomeNewMembers: boolean) =>
  act(
    () => client.rooms[":roomId"].welcome.$put({ param: { roomId }, json: { welcomeNewMembers } }),
    answer([200], RoomWelcomeBody),
  );

/** Manage → Members: the people of the workspace and the pending invites, for an Owner. */
export const fetchMembers = (client: ApiClient, signal?: AbortSignal) =>
  read(() => client.members.$get(undefined, { init: { signal } }), 200, MembersResponse);

/** ADR-0116: workspace Room memory is controlled from Owner-only Manage. */
export const fetchWorkspaceRoomMemory = (client: ApiClient, signal?: AbortSignal) =>
  read(() => client["room-memory"].settings.$get(undefined, { init: { signal } }), 200, RoomMemorySettingsBody);

export const saveWorkspaceRoomMemory = (client: ApiClient, enabled: boolean) =>
  act(() => client["room-memory"].settings.$put({ json: { enabled } }), answer([200], RoomMemorySettingsBody));

/** Manage → Governance (#948, #996): "Who can create agents" and "Who can create Skills", for an Owner. */
export const fetchGovernance = (client: ApiClient, signal?: AbortSignal) =>
  read(() => client.governance.$get(undefined, { init: { signal } }), 200, GovernanceResponse);

/** Both Governance options, as the page shows them: Everyone, Owners only, or the groups chosen. */
export const saveGovernance = (client: ApiClient, governance: GovernanceBody) =>
  act(() => client.governance.$put({ json: governance }), answer([200], GovernanceResponse));

/** Manage → Security (#997): the workspace's email domains, for an Owner. */
export const fetchDomains = (client: ApiClient, signal?: AbortSignal) =>
  read(() => client.security.domains.$get(undefined, { init: { signal } }), 200, DomainListResponse);

/**
 * #997: a change of Security. Besides `act`'s refusals, a 400 (not a domain), a 422 (a personal email domain, a record
 * not found) and the 503 of a DNS that did not answer carry what to say, as the API said it; a 503 of anything else is
 * the API down.
 */
const securityAct = <T>(request: () => Promise<Response>, then: (res: Response) => Promise<ApiResult<T>>) =>
  act(request, async (res) =>
    [400, 422].includes(res.status) || (await dnsUnavailable(res)) ? refusal(res) : then(res),
  );

/** Whether the answer is the API's problem saying the DNS did not answer; only a 503 carries that code. */
async function dnsUnavailable(res: Response): Promise<boolean> {
  const problem = Problem.safeParse(
    await res
      .clone()
      .json()
      .catch(() => undefined),
  );
  return problem.success && problem.data.code === "dns_unavailable";
}

/** #997: adds the domain to Security, pending until its TXT record is found. */
export const addDomain = (client: ApiClient, domain: string) =>
  securityAct(() => client.security.domains.$post({ json: { domain } }), answer([201], DomainResponse));

/** #997: asks the API to look for the domain's TXT record now. */
export const verifyDomain = (client: ApiClient, domainId: string) =>
  securityAct(
    () => client.security.domains[":domainId"].verify.$post({ param: { domainId } }),
    answer([200], DomainResponse),
  );

/** #997: takes the domain out of Security. */
export const removeDomain = (client: ApiClient, domainId: string) =>
  securityAct(() => client.security.domains[":domainId"].$delete({ param: { domainId } }), noContent);

/** "Make owner" (`owner`) or "Change to member" (`member`). */
export const changeWorkspaceRole = (client: ApiClient, userId: string, role: "owner" | "manager" | "member") =>
  act(() => client.members[":userId"].role.$put({ param: { userId }, json: { role } }), answer([200], MemberResponse));

/** "Allow creating agents" (`true`) or "Stop allowing creating agents" (`false`). */
export const setAgentPermission = (client: ApiClient, userId: string, allowed: boolean) =>
  act(
    () => client.members[":userId"]["agent-permission"].$put({ param: { userId }, json: { allowed } }),
    answer([200], MemberResponse),
  );

/** "Remove from workspace", or "Leave workspace" when `userId` is the person's own. */
export const removeFromWorkspace = (client: ApiClient, userId: string) =>
  act(() => client.members[":userId"].$delete({ param: { userId } }), noContent);

/** Invites one email: 201 for a new invite, 200 when a pending invite of the email was renewed. */
export const inviteEmail = (client: ApiClient, email: string) =>
  act(() => client.invites.$post({ json: { email } }), answer([201, 200], InviteSentResponse));

/** "Resend invite": 7 more days and a new link. */
export const resendInvite = (client: ApiClient, inviteId: string) =>
  act(() => client.invites[":inviteId"].resend.$post({ param: { inviteId } }), answer([200], InviteSentResponse));

/** "Revoke invite": its link stops working. */
export const revokeInvite = (client: ApiClient, inviteId: string) =>
  act(() => client.invites[":inviteId"].revoke.$post({ param: { inviteId } }), noContent);

/** The invite behind a link, for the screen with "Join workspace"; a refusal says why it cannot be used. */
export const previewInvite = (client: ApiClient, token: string, signal?: AbortSignal) =>
  act(
    () => client.invites.preview.$post({ json: { token } }, { init: { signal } }),
    answer([200], InvitePreviewResponse),
  );

/** "Join workspace", with the person's name when their account has none (#1080). A 422 is `name_required`. */
export const acceptInvite = (client: ApiClient, token: string, name?: string) =>
  act(
    () => client.invites.accept.$post({ json: name === undefined ? { token } : { token, name } }),
    (res) => (res.status === 422 ? refusedWithCode(res) : answer([200], WorkspaceResponse)(res)),
  );

/** Emails a sign-in link to `email`. The API answers the same whether or not the address has an account. */
export async function sendSignInLink(
  client: ApiClient,
  email: string,
  returnTo: string,
): Promise<ApiResult<null> | { ok: false; failure: "rate_limited" }> {
  try {
    const res = await client.auth["email-link"].$post({ json: { email, returnTo } });
    if (res.status === 429) return { ok: false, failure: "rate_limited" };
    return res.status === 204 ? { ok: true, value: null } : { ok: false, failure: "unexpected" };
  } catch {
    return { ok: false, failure: "unreachable" };
  }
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
export const fetchSignInPeople = (client: ApiClient, signal?: AbortSignal) =>
  read(() => client.auth.people.$get(undefined, { init: { signal } }), 200, SignInPeopleResponse);

/** The address that signs in as a person and comes back to `returnTo`. */
export const signInAsUrl = (userId: string, returnTo: string) =>
  `${API_BASE}/auth/sign-in-as/${userId}?returnTo=${encodeURIComponent(returnTo)}`;

/** The catalog of agents of the workspace (#16): every agent, archived ones included, and whether the person creates. */
export const fetchAgents = (client: ApiClient, signal?: AbortSignal) =>
  read(() => client.agents.$get(undefined, { init: { signal } }), 200, AgentListResponse);

/** #950: Manage → Models, the providers and models of the workspace with their switches, for an Owner. */
export const fetchModelSettings = (client: ApiClient, signal?: AbortSignal) =>
  read(() => client.models.$get(undefined, { init: { signal } }), 200, ModelSettingsResponse);

/** #950: saves the whole choice of models; a 400 is a refusal with its code, as a default switched off. */
export async function saveModelSettings(
  client: ApiClient,
  body: ModelSettingsBody,
): Promise<ApiResult<ModelSettingsResponse> | Refused> {
  let res: Response;
  try {
    res = await client.models.$put({ json: body });
  } catch {
    return { ok: false, failure: "unreachable" };
  }
  if ([400, 403].includes(res.status)) return refusedWithCode(res);
  return read(async () => res, 200, ModelSettingsResponse);
}

/**
 * #1166: the workspace's ChatGPT subscription, or `null` when Manage → Models has no such section for the person (a 404:
 * the feature is off, or they are not an Owner).
 */
export async function fetchModelSubscription(
  client: ApiClient,
  signal?: AbortSignal,
): Promise<ApiResult<ModelSubscriptionResponse | null>> {
  let res: Response;
  try {
    res = await client.models.subscriptions["openai-codex"].$get(undefined, { init: { signal } });
  } catch {
    return { ok: false, failure: "unreachable" };
  }
  if (res.status === 404) return { ok: true, value: null };
  return read(async () => res, 200, ModelSubscriptionResponse);
}

/** #1166: starts a device code; a 409 (connected already) or a 503 (the sign-in is down) is a refusal with its text. */
export async function connectModelSubscription(
  client: ApiClient,
): Promise<ApiResult<ModelSubscriptionDeviceCode> | Refused> {
  let res: Response;
  try {
    res = await client.models.subscriptions["openai-codex"].connect.$post();
  } catch {
    return { ok: false, failure: "unreachable" };
  }
  if ([404, 409, 503].includes(res.status)) return refusedWithCode(res);
  return read(async () => res, 201, ModelSubscriptionDeviceCode);
}

/** #1166: asks once whether the person finished signing in at the provider. */
export async function pollModelSubscription(client: ApiClient): Promise<ApiResult<ModelSubscriptionPoll> | Refused> {
  let res: Response;
  try {
    res = await client.models.subscriptions["openai-codex"].poll.$post();
  } catch {
    return { ok: false, failure: "unreachable" };
  }
  if ([404, 409].includes(res.status)) return refusedWithCode(res);
  return read(async () => res, 200, ModelSubscriptionPoll);
}

/** #1166: disconnects the subscription; the vault forgets its tokens. */
export async function disconnectModelSubscription(client: ApiClient): Promise<ApiResult<null> | Refused> {
  let res: Response;
  try {
    res = await client.models.subscriptions["openai-codex"].$delete();
  } catch {
    return { ok: false, failure: "unreachable" };
  }
  if (res.status === 204) return { ok: true, value: null };
  if (res.status === 401) return { ok: false, failure: "unauthenticated" };
  if ([404, 503].includes(res.status)) return refusedWithCode(res);
  return { ok: false, failure: res.status >= 500 ? "unavailable" : "unexpected" };
}

/** The models an agent can use, from every provider the workspace left on, and the default of a new agent (#950). */
export const fetchModels = (client: ApiClient, signal?: AbortSignal) =>
  read(() => client.agents.models.$get(undefined, { init: { signal } }), 200, ModelListResponse);

// #390: a refusal of the Tools shows in the form's Tools section, as one of a text field shows on it.
type AgentField = keyof AgentBody;

/** A change the API refused, with the field it is about (`null` when it is about no field) and the message to show. */
export type AgentRefusal = { ok: false; failure: "refused"; field: AgentField | null; message: string };

const AGENT_FIELDS: readonly AgentField[] = ["name", "description", "instructions", "model", "toolIds", "skillIds"];
// #756: a refusal of the Collections shows in Capabilities and knowledge.
const REFUSABLE_FIELDS: readonly AgentField[] = [...AGENT_FIELDS, "collectionIds"];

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
  // #384: a Tool that is not an active one of the workspace is a 422 on `toolIds`.
  if ([400, 403, 404, 409, 422].includes(res.status)) {
    const problem = Problem.safeParse(await res.json().catch(() => undefined));
    if (!problem.success) return { ok: false, failure: "unexpected" };
    // The field errors start with the field (`name: …`), as the API writes them for the contract and the name.
    const [, prefix, message] = /^(\w+): (.*)$/.exec(problem.data.detail ?? "") ?? [];
    const field = REFUSABLE_FIELDS.find((known) => known === prefix);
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

/** #429: one agent, for its page; one of another workspace, or none, is refused as not found. */
export const fetchAgent = (client: ApiClient, agentId: string, signal?: AbortSignal) =>
  decided(
    () => client.agents[":agentId"].$get({ param: { agentId } }, { init: { signal } }),
    200,
    AgentResponse,
    [400, 404],
  );

/**
 * The Rooms the agent is in that the person sees, and how many others: the confirmation of archiving it (#17) and the
 * agent's Used by (#429).
 */
export const fetchAgentRooms = (client: ApiClient, agentId: string, signal?: AbortSignal) =>
  read(
    () => client.agents[":agentId"].rooms.$get({ param: { agentId } }, { init: { signal } }),
    200,
    AgentRoomsResponse,
  );

/** ADR-0169: who talks to the agent in a personal conversation, and whether the person may change it. */
export const fetchTalkAudience = (client: ApiClient, agentId: string, signal?: AbortSignal) =>
  read(
    () => client.agents[":agentId"]["talk-audience"].$get({ param: { agentId } }, { init: { signal } }),
    200,
    TalkAudienceResponse,
  );

/** ADR-0169: who manages the agent sets who talks to it; a refusal carries what to say. */
export const saveTalkAudience = (client: ApiClient, agentId: string, audience: TalkAudienceBody) =>
  act(
    () => client.agents[":agentId"]["talk-audience"].$put({ param: { agentId }, json: audience }),
    // A person or a group no longer of the workspace: the API's 422 says which kind.
    (res) => (res.status === 422 ? refusal(res) : answer([200], TalkAudienceResponse)(res)),
  );

export const previewAgentKnowledgeImpact = (
  client: ApiClient,
  agentId: string,
  collectionIds: string[],
  signal?: AbortSignal,
) =>
  read(
    () =>
      client.agents[":agentId"]["knowledge-impact"].$post(
        { param: { agentId }, json: { collectionIds } },
        { init: { signal } },
      ),
    200,
    AgentKnowledgeImpactResponse,
  );

/** #429: a Collection's Used by, the Rooms it is in: by name those the person is in, the others counted. */
export const fetchCollectionRooms = (client: ApiClient, collectionId: string, signal?: AbortSignal) =>
  read(
    () => client.collections[":collectionId"].rooms.$get({ param: { collectionId } }, { init: { signal } }),
    200,
    CollectionRoomsResponse,
  );

/** #758 (ADR-0082): the agents of a Collection's Used by, those the person sees by name and the others counted. */
export const fetchCollectionAgents = (client: ApiClient, collectionId: string, signal?: AbortSignal) =>
  read(
    () => client.collections[":collectionId"].agents.$get({ param: { collectionId } }, { init: { signal } }),
    200,
    CollectionAgentsResponse,
  );

/** Library → Collections (#245): an Owner gets every Collection, a member the ones they were given access to. */
export const fetchCollections = (client: ApiClient, signal?: AbortSignal) =>
  read(() => client.collections.$get(undefined, { init: { signal } }), 200, CollectionListResponse);

/** `not_found`: the Collection does not exist, or the person has no access to it; the API does not say which. */
export async function fetchCollection(
  client: ApiClient,
  collectionId: string,
  signal?: AbortSignal,
): Promise<ApiResult<CollectionResponse> | { ok: false; failure: "not_found" }> {
  let res: Response;
  try {
    res = await client.collections[":collectionId"].$get({ param: { collectionId } }, { init: { signal } });
  } catch {
    return { ok: false, failure: "unreachable" };
  }
  // A 400 is an address that is not a Collection id: for the person, the same as one that does not exist.
  if (res.status === 404 || res.status === 400) return { ok: false, failure: "not_found" };
  return read(async () => res, 200, CollectionResponse);
}

/** The Connections of the workspace a Collection picks from, only for Owners. */
export const fetchDataSources = (client: ApiClient, signal?: AbortSignal) =>
  read(() => client.library["data-sources"].$get(undefined, { init: { signal } }), 200, DataSourceListResponse);

/** The children of `parentId`, or the roots of the data source without it, a page at a time. */
export const fetchNodes = (
  client: ApiClient,
  dataSourceId: string,
  parentId?: string,
  cursor?: string,
  signal?: AbortSignal,
) =>
  read(
    () =>
      client.library["data-sources"][":dataSourceId"].nodes.$get(
        {
          param: { dataSourceId },
          query: { ...(parentId === undefined ? {} : { parentId }), ...(cursor === undefined ? {} : { cursor }) },
        },
        { init: { signal } },
      ),
    200,
    NodeListResponse,
  );

type CollectionField = "name" | "items";

/** A change of a Collection the API refused, with the field it is about (`null` for none) and the message to show. */
export type CollectionRefusal = {
  ok: false;
  failure: "refused";
  field: CollectionField | null;
  message: string;
  /** #739: `node_not_found` from a Connection still on its first sync is not the item gone. */
  code: ProblemCode;
};

async function collectionChange<T>(
  request: () => Promise<Response>,
  then: (res: Response) => Promise<ApiResult<T>>,
): Promise<ApiResult<T> | CollectionRefusal> {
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
    const field = prefix === "name" || prefix === "items" ? prefix : null;
    const code = problem.data.code;
    // A field is read only from a prefix that matched, which always comes with its message.
    if (field !== null) return { ok: false, failure: "refused", field, message: String(message), code };
    return { ok: false, failure: "refused", field: null, message: problem.data.detail ?? problem.data.title, code };
  }
  return then(res);
}

type ItemBody = { dataSourceId: string; nodeId?: string };

export const createCollection = (
  client: ApiClient,
  body: {
    name: string;
    items: ItemBody[];
    audience?: "open" | "restricted";
    description?: string;
    /** #1409: groups and people that read a restricted one from its creation. */
    groupIds?: string[];
    userIds?: string[];
  },
) => collectionChange(() => client.collections.$post({ json: body }), answer([201], CollectionResponse));

export const renameCollection = (client: ApiClient, collectionId: string, name: string, description?: string) =>
  collectionChange(
    () =>
      client.collections[":collectionId"].$patch({
        param: { collectionId },
        json: { name, description },
      }),
    noContent,
  );

/** Every item the Collection has after the change, the kept ones included. */
export const setCollectionItems = (client: ApiClient, collectionId: string, items: ItemBody[]) =>
  collectionChange(
    () => client.collections[":collectionId"].items.$put({ param: { collectionId }, json: { items } }),
    noContent,
  );

/**
 * `in_use`: the Collection is linked to Rooms, or known by agents (#754), and was not removed; each count is `null`
 * when the API did not say.
 */
export async function removeCollection(
  client: ApiClient,
  collectionId: string,
): Promise<
  ApiResult<null> | Refused | { ok: false; failure: "in_use"; roomCount: number | null; agentCount: number | null }
> {
  let res: Response;
  try {
    res = await client.collections[":collectionId"].$delete({ param: { collectionId } });
  } catch {
    return { ok: false, failure: "unreachable" };
  }
  if (res.status === 409) {
    const body: unknown = await res.json().catch(() => undefined);
    const problem = Problem.safeParse(body);
    if (problem.success && problem.data.code === "collection_in_use") {
      return {
        ok: false,
        failure: "in_use",
        roomCount: problem.data.roomCount ?? null,
        agentCount: problem.data.agentCount ?? null,
      };
    }
    return refusalOf(body);
  }
  if ([403, 404].includes(res.status)) return refusedWithCode(res);
  return noContent(res);
}

/** Who has access to the Collection, the oldest grant first; only for Owners. */
export const fetchGrants = (client: ApiClient, collectionId: string, signal?: AbortSignal) =>
  read(
    () => client.collections[":collectionId"].grants.$get({ param: { collectionId } }, { init: { signal } }),
    200,
    CollectionGrantListResponse,
  );

/** "Give access": idempotent, giving it again changes nothing. */
export const grantAccess = (client: ApiClient, collectionId: string, userId: string) =>
  act(() => client.collections[":collectionId"].grants[":userId"].$put({ param: { collectionId, userId } }), noContent);

/** ADR-0104: what restricting the Collection takes, for its Owner or maintainers to confirm. */
export const fetchAudienceImpact = (client: ApiClient, collectionId: string, signal?: AbortSignal) =>
  read(
    () =>
      client.collections[":collectionId"]["audience-impact"].$get({ param: { collectionId } }, { init: { signal } }),
    200,
    CollectionAudienceImpactResponse,
  );

/**
 * ADR-0104: opens the Collection, or restricts it naming who keeps reading and who stops; `refused` with
 * `audience_impact_changed` when someone else would lose access, and the impact is read again.
 */
export const changeCollectionAudience = (
  client: ApiClient,
  collectionId: string,
  json: { audience: "open" } | { audience: "restricted"; keepUserIds: string[]; removeUserIds: string[] },
) => act(() => client.collections[":collectionId"].audience.$put({ param: { collectionId }, json }), noContent);

/** #961: a change of a group; a 400, 403, 404 or 409 is a refusal with the message to show and its `code`. */
async function groupChange<T>(
  request: () => Promise<Response>,
  then: (res: Response) => Promise<ApiResult<T>>,
): Promise<ApiResult<T> | Awaited<ReturnType<typeof refusal>>> {
  let res: Response;
  try {
    res = await request();
  } catch {
    return { ok: false, failure: "unreachable" };
  }
  if ([400, 403, 404, 409].includes(res.status)) return refusal(res);
  return then(res);
}

/** Manage → People → Groups (ADR-0105): the active groups of the workspace, by name. */
export const fetchGroups = (client: ApiClient, signal?: AbortSignal) =>
  read(() => client.groups.$get(undefined, { init: { signal } }), 200, GroupListResponse);

/** "New group". */
export const createGroup = (client: ApiClient, name: string) =>
  groupChange(() => client.groups.$post({ json: { name } }), answer([201], GroupResponse));

/** "Rename". */
export const renameGroup = (client: ApiClient, groupId: string, name: string) =>
  groupChange(() => client.groups[":groupId"].$patch({ param: { groupId }, json: { name } }), noContent);

/** Who would lose which Collections, and in how many Rooms, if the group were removed. */
export const fetchGroupRemovalImpact = (client: ApiClient, groupId: string, signal?: AbortSignal) =>
  read(
    () => client.groups[":groupId"]["removal-impact"].$get({ param: { groupId } }, { init: { signal } }),
    200,
    GroupRemovalImpactResponse,
  );

/** "Remove group". */
export const removeGroup = (client: ApiClient, groupId: string) =>
  groupChange(() => client.groups[":groupId"].$delete({ param: { groupId } }), noContent);

/** Puts a person of the workspace in the group: idempotent. */
export const addGroupMember = (client: ApiClient, groupId: string, userId: string) =>
  groupChange(() => client.groups[":groupId"].members[":userId"].$put({ param: { groupId, userId } }), noContent);

/** Takes a person out of the group: idempotent. */
export const removeGroupMember = (client: ApiClient, groupId: string, userId: string) =>
  groupChange(() => client.groups[":groupId"].members[":userId"].$delete({ param: { groupId, userId } }), noContent);

/** The groups with access to the Collection and the others, for its Owners and maintainers. */
export const fetchCollectionGroups = (client: ApiClient, collectionId: string, signal?: AbortSignal) =>
  read(
    () => client.collections[":collectionId"].groups.$get({ param: { collectionId } }, { init: { signal } }),
    200,
    CollectionGroupsResponse,
  );

/** Gives the group access with `role`, or changes the role it has: PATCH grants too (ADR-0105). */
export const setCollectionGroupRole = (
  client: ApiClient,
  collectionId: string,
  groupId: string,
  role: "reader" | "maintainer",
) =>
  groupChange(
    () =>
      client.collections[":collectionId"].groups[":groupId"].$patch({
        param: { collectionId, groupId },
        json: { role },
      }),
    noContent,
  );

/** Takes the group's access away: idempotent. */
export const revokeCollectionGroup = (client: ApiClient, collectionId: string, groupId: string) =>
  groupChange(
    () => client.collections[":collectionId"].groups[":groupId"].$delete({ param: { collectionId, groupId } }),
    noContent,
  );

/** "Remove access": idempotent, as the access already removed stays removed. */
export const revokeAccess = (client: ApiClient, collectionId: string, userId: string) =>
  act(
    () => client.collections[":collectionId"].grants[":userId"].$delete({ param: { collectionId, userId } }),
    noContent,
  );

/**
 * A request whose refusals the screen tells apart by `code` (ADR-0011): an answer with a status of `refusals` is read
 * as the API's problem, `accepted` by `schema`, any other is unexpected.
 */
async function decided<T>(
  request: () => Promise<Response>,
  accepted: number,
  schema: Schema<T>,
  refusals: number[],
): Promise<ApiResult<T> | Refused> {
  let res: Response;
  try {
    res = await request();
  } catch {
    return { ok: false, failure: "unreachable" };
  }
  if (refusals.includes(res.status)) return refusedWithCode(res);
  return read(async () => res, accepted, schema);
}

/** Library → Connections (#257): the sources connected by OAuth, the oldest first; only for Owners. */
export const fetchConnections = (client: ApiClient, signal?: AbortSignal) =>
  read(() => client.library.connections.$get(undefined, { init: { signal } }), 200, ConnectionListResponse);

/** How the sync of a Connection stands. A 404 is a Connection that does not exist, or one the person cannot see. */
export const fetchConnectionSync = (client: ApiClient, connectionId: string, signal?: AbortSignal) =>
  decided(
    () => client.library.connections[":connectionId"].sync.$get({ param: { connectionId } }, { init: { signal } }),
    200,
    ConnectionSyncResponse,
    [400, 403, 404],
  );

/** #429: the Collections that hold the Connection's content, its Used by. */
export const fetchConnectionUsers = (client: ApiClient, connectionId: string, signal?: AbortSignal) =>
  read(
    () =>
      client.library.connections[":connectionId"].collections.$get({ param: { connectionId } }, { init: { signal } }),
    200,
    ConnectionUsersResponse,
  );

/** What the Connection's account sees at the top of the source, and whether each one is synced. */
export const fetchConnectionRoots = (client: ApiClient, connectionId: string, signal?: AbortSignal) =>
  decided(
    () => client.library.connections[":connectionId"].roots.$get({ param: { connectionId } }, { init: { signal } }),
    200,
    ConnectionRootListResponse,
    [403, 404, 503],
  );

/** The roots to sync, in place of the ones before; the sync starts with the answer. */
export const selectConnectionRoots = (client: ApiClient, connectionId: string, rootIds: string[]) =>
  decided(
    () => client.library.connections[":connectionId"].selection.$put({ param: { connectionId }, json: { rootIds } }),
    202,
    ConnectionSyncResponse,
    [403, 404, 422, 503],
  );

/** "Connect": where the browser goes to authorize at the provider (#247). */
export const startConnection = (client: ApiClient, provider: "notion" | "google_drive") =>
  decided(
    () => client.library.connections.start.$post({ json: { provider } }),
    200,
    StartConnectionResponse,
    [403, 503],
  );

/** "Reconnect" (#255): the same way to the provider, for the Connection's credential. */
export const startReconnection = (client: ApiClient, connectionId: string) =>
  decided(
    () => client.library.connections[":connectionId"].reconnect.$post({ param: { connectionId } }),
    200,
    StartConnectionResponse,
    [403, 404, 503],
  );

/** #316: a removal refused because Collections linked to Rooms use what it would remove; `null` when the API did not say. */
export type InUse = { ok: false; failure: "in_use"; roomCount: number | null; collectionCount: number | null };

/** #316: a removal from the Library: done (204), in use (409 `source_in_use`), or refused with the API's code. */
async function removal(request: () => Promise<Response>): Promise<ApiResult<null> | Refused | InUse> {
  let res: Response;
  try {
    res = await request();
  } catch {
    return { ok: false, failure: "unreachable" };
  }
  if (res.status === 409) {
    const body: unknown = await res.json().catch(() => undefined);
    const problem = Problem.safeParse(body);
    if (problem.success && problem.data.code === "source_in_use") {
      const { roomCount = null, collectionCount = null } = problem.data;
      return { ok: false, failure: "in_use", roomCount, collectionCount };
    }
    return refusalOf(body);
  }
  if ([403, 404, 503].includes(res.status)) return refusedWithCode(res);
  return noContent(res);
}

/** #316: an Owner removes a Connection: its sync stops and what it synced leaves the search. */
export const removeConnection = (client: ApiClient, connectionId: string) =>
  removal(() => client.library.connections[":connectionId"].$delete({ param: { connectionId } }));

/** #316: an Owner removes a file sent: it leaves the search and the list. */
export const removeLibraryFile = (client: ApiClient, fileId: string) =>
  removal(() => client.library.files[":fileId"].$delete({ param: { fileId } }));

/** #955: an Owner or maintainer removes a file of the Collection's own folder; 403 for a reader, 404 when not seen. */
export const removeCollectionFile = (client: ApiClient, collectionId: string, fileId: string) =>
  removal(() => client.collections[":collectionId"].files[":fileId"].$delete({ param: { collectionId, fileId } }));

/** Library → Files (#246): the files sent to the Library, the newest first; only for Owners. */
export const fetchLibraryFiles = (client: ApiClient, signal?: AbortSignal) =>
  read(() => client.library.files.$get(undefined, { init: { signal } }), 200, LibraryFileListResponse);

/**
 * Sends one file to the Library, telling how much of it went out as it goes (#298). A file too large (413), of a type
 * it does not take (415), or past the plan's storage limit (402, ADR-0159) is a refusal.
 */
export const uploadLibraryFile = (
  client: ApiClient,
  file: File,
  onProgress: (sent: number, total: number) => void = () => undefined,
) =>
  decided(
    () =>
      client.library.files.$post({ form: { file } }, { fetch: (progressFetches.get(client) ?? xhrFetch)(onProgress) }),
    202,
    LibraryFileResponse,
    [402, 403, 413, 415, 503],
  );

/**
 * #911: an Owner or maintainer sends one file straight to the Collection, which lists it. A reader (403), a Collection
 * not seen (404), a file too large (413), of a type the Library does not take (415) or past the plan's storage limit
 * (402, ADR-0159) is a refusal.
 */
export const uploadCollectionFile = (client: ApiClient, collectionId: string, file: File) =>
  decided(
    () => client.collections[":collectionId"].files.$post({ param: { collectionId }, form: { file } }),
    202,
    LibraryFileResponse,
    [402, 403, 404, 413, 415, 503],
  );

/** #298: what is under a node of the Connection's source, opened in the choice of what to sync. */
export const fetchConnectionChildren = (
  client: ApiClient,
  connectionId: string,
  node: { id: string; kind: ConnectionChildListResponse["children"][number]["kind"] },
  signal?: AbortSignal,
) =>
  decided(
    () =>
      client.library.connections[":connectionId"].children.$get(
        {
          param: { connectionId },
          query: { nodeId: node.id, kind: node.kind },
        },
        { init: { signal } },
      ),
    200,
    ConnectionChildListResponse,
    [403, 404, 503],
  );

/**
 * #298: a page of the Connection's documents cut at the text limit, or of the files its sync skipped, after the
 * `nextCursor` of the page before.
 */
export const fetchConnectionDocuments = (
  client: ApiClient,
  connectionId: string,
  page: { list: "cut" | "skipped"; after?: string; limit: number },
  signal?: AbortSignal,
) =>
  decided(
    () =>
      client.library.connections[":connectionId"].documents.$get(
        {
          param: { connectionId },
          query: {
            list: page.list,
            ...(page.after === undefined ? {} : { after: page.after }),
            limit: String(page.limit),
          },
        },
        { init: { signal } },
      ),
    200,
    ConnectionDocumentListResponse,
    [403, 404],
  );

/** #624: the personal Tools the person may connect their own account to, with theirs. */
export const fetchOwnTools = (client: ApiClient, signal?: AbortSignal) =>
  decided(() => client.me.tools.$get(undefined, { init: { signal } }), 200, OwnToolAccountListResponse, [403, 404]);

/** #624: "Connect": where the person signs in at the Tool's server with their own account. */
export const startOwnToolAccount = (client: ApiClient, toolId: string) =>
  decided(
    () => client.me.tools[":toolId"].connect.$post({ param: { toolId } }),
    200,
    StartConnectionResponse,
    [400, 403, 404, 503],
  );

/** #624: "Disconnect": the person's own account leaves the vault. */
export const disconnectOwnToolAccount = (client: ApiClient, toolId: string) =>
  act(() => client.me.tools[":toolId"].account.$delete({ param: { toolId } }), noContent);

/** #623: the catalog "Add tool" opens with, with the Tool already installed on each server. */
export const fetchToolCatalog = (client: ApiClient, signal?: AbortSignal) =>
  decided(
    () => client.library.tools.catalog.$get(undefined, { init: { signal } }),
    200,
    ToolCatalogResponse,
    [403, 404],
  );

/** Library → Tools (#390): the Tools of the workspace, the oldest first; only for Owners, and a 404 for anyone else. */
export const fetchTools = (client: ApiClient, signal?: AbortSignal) =>
  decided(() => client.library.tools.$get(undefined, { init: { signal } }), 200, ToolListResponse, [403, 404]);

/** One Tool; a 404 is a Tool that does not exist, was retired, or that the person cannot see. */
export const fetchTool = (client: ApiClient, toolId: string, signal?: AbortSignal) =>
  decided(
    () => client.library.tools[":toolId"].$get({ param: { toolId } }, { init: { signal } }),
    200,
    ToolResponse,
    [400, 403, 404],
  );

/** #429: the agents that have the Tool, its Used by. */
/** #1407: what the daily refresh changed in a Tool's list, the most recent first. */
export const fetchToolChanges = (client: ApiClient, toolId: string, signal?: AbortSignal) =>
  read(
    () => client.library.tools[":toolId"].changes.$get({ param: { toolId } }, { init: { signal } }),
    200,
    ToolOperationChangesResponse,
  );

export const fetchToolUsers = (client: ApiClient, toolId: string, signal?: AbortSignal) =>
  read(
    () => client.library.tools[":toolId"].agents.$get({ param: { toolId } }, { init: { signal } }),
    200,
    ToolUsersResponse,
  );

/**
 * "Connect" (#390): the API asks the server for its operations with the token before it keeps anything; a refusal says
 * why by its `code` (`tool_server_refused`, `tool_server_unavailable`, `tool_token_refused`).
 */
export const createTool = (
  client: ApiClient,
  body: {
    name: string;
    serverUrl: string;
    token: string;
    accountName: string;
    audience: { collectionId: string } | null;
  },
) => decided(() => client.library.tools.$post({ json: body }), 201, ToolResponse, [400, 403, 404, 422, 503]);

/** "Audience": the whole workspace (`null`) or one Collection. */
export const changeToolAudience = (client: ApiClient, toolId: string, audience: { collectionId: string } | null) =>
  decided(
    () => client.library.tools[":toolId"].audience.$put({ param: { toolId }, json: { audience } }),
    200,
    ToolResponse,
    [400, 403, 404, 422],
  );

/** "Read", "Ask approval" or "Off" (ADR-0119) for the operations named; the others stay as they are. */
export const classifyToolOperations = (
  client: ApiClient,
  toolId: string,
  operations: Array<{ name: string; access: "read" | "write" | "sensitive" | "off" }>,
) =>
  decided(
    () => client.library.tools[":toolId"].operations.$put({ param: { toolId }, json: { operations } }),
    200,
    ToolResponse,
    [400, 403, 404, 422],
  );

/** ADR-0168: each active agent's level on the Tool (`null`: its version does not have the Tool); for an Owner. */
export const fetchToolAccess = (client: ApiClient, toolId: string, signal?: AbortSignal) =>
  read(
    () => client.library.tools[":toolId"].access.$get({ param: { toolId } }, { init: { signal } }),
    200,
    AgentToolAccessResponse,
  );

/** ADR-0168: the agent's level on each active Tool, for its editor; for an Owner. */
export const fetchAgentToolAccess = (client: ApiClient, agentId: string, signal?: AbortSignal) =>
  read(
    () => client.library.tools.access.$get({ query: { agentId } }, { init: { signal } }),
    200,
    AgentToolAccessResponse,
  );

/** ADR-0168: an Owner sets an agent's level on a Tool its version has. */
export const setAgentToolAccess = (client: ApiClient, toolId: string, agentId: string, level: ToolAccessLevel) =>
  act(
    () => client.library.tools[":toolId"].access[":agentId"].$put({ param: { toolId, agentId }, json: { level } }),
    noContent,
  );

/** ADR-0168: the Tool's writes that ran without a person's approval, the most recent first; for an Owner. */
export const fetchUnapprovedWrites = (client: ApiClient, toolId: string, signal?: AbortSignal) =>
  read(
    () => client.library.tools[":toolId"]["unapproved-writes"].$get({ param: { toolId } }, { init: { signal } }),
    200,
    UnapprovedWritesResponse,
  );

/** "Replace token" and "Update list" (ADR-0063): the operations are read again with the token sent, which then stays. */
export const replaceToolToken = (client: ApiClient, toolId: string, body: { token: string; accountName?: string }) =>
  decided(
    () => client.library.tools[":toolId"].token.$post({ param: { toolId }, json: body }),
    200,
    ToolResponse,
    [400, 403, 404, 422, 503],
  );

/** #622: "Continue to …": where the browser goes to sign in at the Tool's server with the shared account. */
export const startToolOAuth = (
  client: ApiClient,
  body: {
    name: string;
    serverUrl: string;
    audience: { collectionId: string } | null;
    accountMode?: "shared" | "personal";
  },
) =>
  decided(
    () => client.library.tools.oauth.start.$post({ json: body }),
    200,
    StartConnectionResponse,
    [400, 403, 404, 422, 503],
  );

/** #622: "Reconnect": the same sign-in, for the Tool connected by OAuth whose account stopped working. */
export const startToolReconnection = (client: ApiClient, toolId: string) =>
  decided(
    () => client.library.tools[":toolId"].reconnect.$post({ param: { toolId } }),
    200,
    StartConnectionResponse,
    [403, 404, 409, 422, 503],
  );

/** "Remove tool": agents stop using it in every Room, and its token leaves the vault. */
export const retireTool = (client: ApiClient, toolId: string) =>
  act(() => client.library.tools[":toolId"].$delete({ param: { toolId } }), noContent);

/** #390: the Tools to pick in the agent's editor, for whoever creates agents. */
export const fetchAgentToolChoices = (client: ApiClient, signal?: AbortSignal) =>
  read(() => client.agents.tools.$get(undefined, { init: { signal } }), 200, AgentToolChoiceListResponse);

/** #645: the active Skills of the workspace an agent may be given; an archived one is not offered (#644). */
export const fetchAgentSkillChoices = (client: ApiClient, signal?: AbortSignal) =>
  read(() => client.agents.skills.$get(undefined, { init: { signal } }), 200, AgentSkillChoiceListResponse);

/** Library → Skills (#645): every Skill, archived ones included; only for Owners, and a 404 for anyone else. */
export const fetchSkills = (client: ApiClient, signal?: AbortSignal) =>
  decided(() => client.library.skills.$get(undefined, { init: { signal } }), 200, SkillListResponse, [403, 404]);

/** One Skill; a 404 is a Skill that does not exist, or one the person cannot see. */
export const fetchSkill = (client: ApiClient, skillId: string, signal?: AbortSignal) =>
  decided(
    () => client.library.skills[":skillId"].$get({ param: { skillId } }, { init: { signal } }),
    200,
    SkillResponse,
    [400, 403, 404],
  );

type SkillField = keyof SkillBody;

/** A change of a Skill the API refused, with the field it is about (`null` for none) and the message to show. */
export type SkillRefusal = { ok: false; failure: "refused"; field: SkillField | null; message: string };

const SKILL_FIELDS: readonly SkillField[] = ["name", "description", "whenToUse", "instructions", "toolIds"];

const REFUSED = [400, 403, 404, 409, 422];

async function skillRefusalOf(res: Response): Promise<{ ok: false; failure: "unexpected" } | SkillRefusal> {
  const problem = Problem.safeParse(await res.json().catch(() => undefined));
  if (!problem.success) return { ok: false, failure: "unexpected" };
  // The field errors start with the field (`name: …`), as the API writes them.
  // Stryker disable next-line StringLiteral: an absent detail and the fallback mutant both have no field prefix, so both use the Problem title below.
  // Stryker disable next-line ArrayDeclaration: the fallback has no prefix or message captures, even when Stryker inserts its one placeholder element.
  const [, prefix, message] = /^(\w+): (.*)$/.exec(problem.data.detail ?? "") ?? [];
  const field = SKILL_FIELDS.find((known) => known === prefix);
  if (field !== undefined) {
    // Stryker disable next-line StringLiteral: a recognized field comes from a successful regex match, whose second capture always exists, including the empty string.
    const text = message ?? "";
    return { ok: false, failure: "refused", field, message: text };
  }
  return { ok: false, failure: "refused", field: null, message: problem.data.detail ?? problem.data.title };
}

const skillChange = (request: () => Promise<Response>, accepted: 200 | 201) =>
  fieldedChange(request, accepted, SkillResponse);

async function fieldedChange<T>(
  request: () => Promise<Response>,
  accepted: 200 | 201,
  schema: Schema<T>,
): Promise<ApiResult<T> | SkillRefusal> {
  let res: Response;
  try {
    res = await request();
  } catch {
    return { ok: false, failure: "unreachable" };
  }
  if (REFUSED.includes(res.status)) return skillRefusalOf(res);
  return read(async () => res, accepted, schema);
}

/**
 * #848: validates what Metis proposed in the conversation. Create sends nothing; the editor sends what was saved in it.
 * A refusal keeps the proposal open, and reads as the editor's own save.
 */
export const acceptProposal = (client: ApiClient, conversationId: string, proposalId: string, skill?: SkillBody) =>
  fieldedChange(
    () =>
      client.conversations[":conversationId"].proposals[":proposalId"].accept.$post({
        param: { conversationId, proposalId },
        json: { skill },
      }),
    200,
    AcceptedProposal,
  );

/** #848: Decline; nothing is created. A 204 has no body to read. */
export async function declineProposal(
  client: ApiClient,
  conversationId: string,
  proposalId: string,
): Promise<ApiResult<null> | SkillRefusal> {
  let res: Response;
  try {
    res = await client.conversations[":conversationId"].proposals[":proposalId"].decline.$post({
      param: { conversationId, proposalId },
    });
  } catch {
    return { ok: false, failure: "unreachable" };
  }
  if (res.status === 204) return { ok: true, value: null };
  if (res.status === 401) return { ok: false, failure: "unauthenticated" };
  if (REFUSED.includes(res.status)) return skillRefusalOf(res);
  return { ok: false, failure: "unexpected" };
}

export const createSkill = (client: ApiClient, body: SkillBody) =>
  skillChange(() => client.library.skills.$post({ json: body }), 201);

export const editSkill = (client: ApiClient, skillId: string, body: SkillBody) =>
  skillChange(() => client.library.skills[":skillId"].$put({ param: { skillId }, json: body }), 200);

export const archiveSkill = (client: ApiClient, skillId: string) =>
  skillChange(() => client.library.skills[":skillId"].archive.$post({ param: { skillId } }), 200);

export const restoreSkill = (client: ApiClient, skillId: string) =>
  skillChange(() => client.library.skills[":skillId"].restore.$post({ param: { skillId } }), 200);

/** #391: one decision per client eventId, including a resend whose earlier answer was lost. */
export const decideApproval = (
  client: ApiClient,
  roomId: string,
  approvalId: string,
  json:
    | { eventId: string; decision: "approve"; alwaysAllow?: "room" | "everywhere" }
    | { eventId: string; decision: "decline"; reason?: string },
) =>
  act(
    () => client.rooms[":roomId"].approvals[":approvalId"].decision.$post({ param: { roomId, approvalId }, json }),
    noContent,
  );

/** ADR-0119: the standing "Always allow" rules the person sees, of one agent when given. */
export const fetchApprovalRules = (client: ApiClient, agentId?: string, signal?: AbortSignal) =>
  read(
    () => client["approval-rules"].$get({ query: agentId === undefined ? {} : { agentId } }, { init: { signal } }),
    200,
    ApprovalRuleListResponse,
  );

/** ADR-0119: revokes a rule; the agent's next identical action asks the Room again. */
export const revokeApprovalRule = (client: ApiClient, ruleId: string) =>
  act(() => client["approval-rules"][":ruleId"].$delete({ param: { ruleId } }), noContent);

/** #1405: the requests for a Tool of the Room the person may see, and whether they decide them; none for who may not. */
export const fetchRoomToolRequests = (client: ApiClient, roomId: string, signal?: AbortSignal) =>
  read(
    () => client["tool-requests"].room[":roomId"].$get({ param: { roomId } }, { init: { signal } }),
    200,
    RoomToolRequestsResponse,
  );

/** #1405: the pending requests for a Tool of the workspace, for an Owner in Manage. */
export const fetchPendingToolRequests = (client: ApiClient, signal?: AbortSignal) =>
  read(() => client["tool-requests"].$get(undefined, { init: { signal } }), 200, PendingToolRequestsResponse);

/** #1405: an Owner gives the agent the Tool, or declines; a refusal says why (decided already, Tool unavailable). */
export const decideToolRequest = (client: ApiClient, toolRequestId: string, decision: "accept" | "decline") =>
  act(
    () => client["tool-requests"][":toolRequestId"].decision.$post({ param: { toolRequestId }, json: { decision } }),
    answer([200], ToolRequestDecisionResponse),
  );

/** ADR-0101: role changes remain scoped to the Collection's access policy. */
export const setCollectionGrantRole = (
  client: ApiClient,
  collectionId: string,
  userId: string,
  role: "reader" | "maintainer",
) =>
  act(
    () =>
      client.collections[":collectionId"].grants[":userId"].$patch({ param: { collectionId, userId }, json: { role } }),
    noContent,
  );

export const fetchCollectionPeople = (client: ApiClient, collectionId: string, signal?: AbortSignal) =>
  read(
    () => client.collections[":collectionId"].people.$get({ param: { collectionId } }, { init: { signal } }),
    200,
    CollectionPeopleResponse,
  );
/** #905: read a page's current reactions independently of how old its messages are. */
export async function fetchReactions(client: ApiClient, roomId: string, seqs: number[], signal?: AbortSignal) {
  return read(
    () =>
      client.rooms[":roomId"].reactions.$get(
        { param: { roomId }, query: { seqs: seqs.join(",") } },
        { init: { signal } },
      ),
    200,
    ReactionsResponse,
  );
}

export async function changeReaction(
  client: ApiClient,
  roomId: string,
  input: { eventId: string; messageSeq: number; emoji: ReactionEmoji | null },
) {
  let res: Response;
  try {
    res = await client.rooms[":roomId"].reactions.$post({ param: { roomId }, json: input });
  } catch {
    return { ok: false as const, failure: "unreachable" as const };
  }
  return read(async () => res, res.status === 200 ? 200 : 201, RoomEvent);
}

export const fetchCollectionDigests = (client: ApiClient, collectionId: string, signal?: AbortSignal) =>
  read(
    () =>
      client["memory-propagation"].collections[":collectionId"].digests.$get(
        { param: { collectionId }, query: {} },
        { init: { signal, cache: "no-store" } },
      ),
    200,
    CollectionDigestResponse,
  );

/**
 * Launch pack (ADR-0121): the first run of a new workspace and its checklist, for its Owner. `not_found` for anyone
 * else and for a workspace from before it: nothing to show.
 */
export async function fetchOnboarding(
  client: ApiClient,
  signal?: AbortSignal,
): Promise<ApiResult<OnboardingResponse> | { ok: false; failure: "not_found" }> {
  let res: Response;
  try {
    res = await client.onboarding.$get(undefined, { init: { signal } });
  } catch {
    return { ok: false, failure: "unreachable" };
  }
  if (res.status === 404) return { ok: false, failure: "not_found" };
  return read(async () => res, 200, OnboardingResponse);
}

/**
 * The workspace step: what the company does in one sentence, or `null` to skip it; #1412: its area and a new name for
 * the workspace, when given.
 */
export const answerCompanyStep = (client: ApiClient, body: CompanyStepBody) =>
  act(() => client.onboarding.company.$put({ json: body }), answer([200], OnboardingResponse));

/** #1412 (ADR-0172): the knowledge step left, with a file or a Tool, or skipped. */
export const finishKnowledgeStep = (client: ApiClient) =>
  act(() => client.onboarding.knowledge.done.$post(), answer([200], OnboardingResponse));

/** #1412 (ADR-0172): the plan step left, on the Trial or after the checkout; the plan itself is the webhook's. */
export const finishPlanStep = (client: ApiClient, choice: PlanStepBody["choice"]) =>
  act(() => client.onboarding.plan.done.$post({ json: { choice } }), answer([200], OnboardingResponse));

/** The invite step left, with or without an invite sent. */
export const finishInviteStep = (client: ApiClient) =>
  act(() => client.onboarding.invite.done.$post(), answer([200], OnboardingResponse));

/** The checklist closed for good. */
export const dismissChecklist = (client: ApiClient) =>
  act(() => client.onboarding.checklist.dismiss.$post(), answer([200], OnboardingResponse));

/** The team templates, and whether the person may apply one (Governance, #948). */
export const fetchTeamTemplates = (client: ApiClient, signal?: AbortSignal) =>
  read(() => client["team-templates"].$get(undefined, { init: { signal } }), 200, TeamTemplateListResponse);

/** One click: the agents of the template, put in the default Room. A 400 is no model for new agents. */
export async function createTeam(
  client: ApiClient,
  templateId: string,
): Promise<ApiResult<CreatedTeamResponse> | Refused> {
  let res: Response;
  try {
    res = await client["team-templates"][":templateId"].team.$post({ param: { templateId } });
  } catch {
    return { ok: false, failure: "unreachable" };
  }
  if ([400, 403, 404].includes(res.status)) return refusedWithCode(res);
  return read(async () => res, 201, CreatedTeamResponse);
}
// ADR-0123: Routines. A refusal carries the problem's code (`routine_target_unavailable`, `routine_paused`, …).
const ROUTINE_REFUSALS = [400, 403, 404, 409, 422, 429];
const RoutineFiring = RoutineFiringListResponse.shape.firings.element;

/** The caller's own Routines (an Owner sees all), only those of one agent with `agentId`. */
export const fetchRoutines = (client: ApiClient, agentId: string | null, signal?: AbortSignal) =>
  read(
    () => client.routines.$get({ query: agentId === null ? {} : { agentId } }, { init: { signal } }),
    200,
    RoutineListResponse,
  );

/** A new Routine; a webhook one comes with its secret path, shown once. */
export const createRoutine = (client: ApiClient, body: CreateRoutineBody) =>
  decided(() => client.routines.$post({ json: body }), 201, CreatedRoutineResponse, ROUTINE_REFUSALS);

export const editRoutine = (client: ApiClient, routineId: string, body: UpdateRoutineBody) =>
  decided(
    () => client.routines[":routineId"].$patch({ param: { routineId }, json: body }),
    200,
    RoutineResponse,
    ROUTINE_REFUSALS,
  );

export const pauseRoutine = (client: ApiClient, routineId: string) =>
  decided(
    () => client.routines[":routineId"].pause.$post({ param: { routineId } }),
    200,
    RoutineResponse,
    ROUTINE_REFUSALS,
  );

export const resumeRoutine = (client: ApiClient, routineId: string) =>
  decided(
    () => client.routines[":routineId"].resume.$post({ param: { routineId } }),
    200,
    RoutineResponse,
    ROUTINE_REFUSALS,
  );

/** "Run now": the same `eventId` on a retry fires once; a duplicate answers 200, a new firing 201. */
export const runRoutine = (client: ApiClient, routineId: string, eventId: string) =>
  act(
    () => client.routines[":routineId"].run.$post({ param: { routineId }, json: { eventId } }),
    async (res) => {
      if ([400, 422, 429].includes(res.status)) return refusedWithCode(res);
      return answer([201, 200], RoutineFiring)(res);
    },
  );

/** A new webhook token; the old one stops working. */
export const replaceRoutineWebhook = (client: ApiClient, routineId: string) =>
  decided(
    () => client.routines[":routineId"]["webhook-token"].$post({ param: { routineId } }),
    200,
    WebhookTokenResponse,
    ROUTINE_REFUSALS,
  );

export const deleteRoutine = (client: ApiClient, routineId: string) =>
  act(() => client.routines[":routineId"].$delete({ param: { routineId } }), noContent);

/** A Routine's firings, the newest first. */
export const fetchRoutineFirings = (client: ApiClient, routineId: string, signal?: AbortSignal) =>
  read(
    () => client.routines[":routineId"].firings.$get({ param: { routineId } }, { init: { signal } }),
    200,
    RoutineFiringListResponse,
  );

/** ADR-0135: the person's direct messages, the most recent activity first, with what the other wrote unread. */
export const fetchDirectMessages = (client: ApiClient, signal?: AbortSignal) =>
  read(() => client["direct-messages"].$get(undefined, { init: { signal } }), 200, DirectMessageListResponse);

/** ADR-0135: whom the person may open a direct message with: the other active people of the workspace. */
export const fetchPeopleToMessage = (client: ApiClient, signal?: AbortSignal) =>
  read(() => client["direct-messages"].people.$get(undefined, { init: { signal } }), 200, DirectMessagePeopleResponse);

/**
 * ADR-0135: opens the direct message with the person, the one there is or a new one. `not_found`: the person left the
 * workspace, or is not in it; the API does not say which.
 */
export const openDirectMessage = (client: ApiClient, userId: string) =>
  act(() => client["direct-messages"].$post({ json: { userId } }), answer([200, 201], DirectMessageSummary));
