import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { nameBasedUuid, uuidv7 } from "../../platform/ids.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import type { ToolRequestOutcome } from "../../ports/agent-runtime.ts";
import { giveAgentTool } from "../agents/index.ts";
import { findPeopleNames } from "../identity/index.ts";
import { canDecideToolRequest, canRunAnswerFor, canSeeToolRequest } from "../policy/index.ts";
import {
  announceRoomEvent,
  appendEvent,
  appendEventIn,
  findPermissionsVersion,
  requireRoomAccess,
} from "../rooms/index.ts";
import { agentCollections } from "./agent-collections.ts";
import { agentSkills } from "./agent-skills.ts";
import { agentTools } from "./agent-tools.ts";
import { findCreator, holdCreator } from "./creators.ts";
import { listSuggestedTools } from "./operation-search-scope.ts";
import {
  decideToolRequestRow,
  findOpenOrDeclinedRequest,
  findToolRequest,
  insertToolRequest,
  listPendingToolRequestRows,
  listRoomToolRequestRows,
  type ToolRequestStatus,
} from "./tool-requests.repo.ts";
import { findToolRecord } from "./tools.repo.ts";

// #1405: an agent asks the Owners for a Tool of the workspace it was not given; an Owner gives it or declines. Each
// surface has its rule in `policy`, read again at each use (the review of the discoveries): asking is what the search
// may name (`canSuggestToolInRoom`), seeing the card is `canSeeToolRequest`, deciding is `canDecideToolRequest`, and the
// next run uses the Tool by the Room's rules (`toolRefusalInRoom`). The Room's log keeps only ids.

/** At most this many characters of the agent's reason are kept. */
const REASON_MAX = 500;

type RequestRefusal =
  | { code: "not_available" }
  | { code: "pending" }
  | { code: "declined" }
  | { code: "permissions_changed"; current: number };

/**
 * #1405: the run's request, in the name of who asked for the run (`auth`), for the Tool named `toolName`. Only a Tool
 * the search may name in the Room now (`listSuggestedTools`, read under the Room's lock): active, for the whole
 * workspace, not the agent's, in a run a person asked for, and seen by name by who asked and by every person of the
 * Room. One pending request per agent and Tool, by their ids (the unique index), in any Room; a declined one is not
 * asked again. The request and its `tool_request.created` commit together; the event carries only the request's id.
 */
export async function requestToolForAgent(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger">,
  auth: AuthContext,
  input: {
    roomId: string;
    agentId: string;
    runId: string;
    agentToolIds: string[];
    byRoutine: boolean;
    permissionsVersion: number | null;
    toolName: string;
    reason: string;
  },
): Promise<Result<{ outcome: "requested"; toolName: string }, RequestRefusal>> {
  const now = deps.clock.now();
  const toolRequestId = uuidv7(now);
  const name = input.toolName.trim().toLowerCase();
  let asked: { id: string; name: string } | undefined;
  const appended = await appendEvent<RequestRefusal>(
    deps,
    auth,
    {
      roomId: input.roomId,
      // The same Tool asked in the same run is the same request: a repeated step finds it.
      eventId: nameBasedUuid(`tool_request.created:${input.runId}:${name}`),
      type: "tool_request.created",
      // #19: only a reply and an approval's request, past the Room Output Gate, are written as the agent; the request
      // checks the Room's permissions version as the gate does, and says which agent asked.
      author: { type: "system" },
      payload: { toolRequestId, agentId: input.agentId },
    },
    {
      authorize: async (tx) => {
        const access = await requireRoomAccess({ db: tx, logger: deps.logger }, auth, input.roomId, canRunAnswerFor);
        if (!access.ok) return err({ code: "not_available" });
        const current = await findPermissionsVersion(tx, auth, input.roomId);
        if (current === undefined) return err({ code: "not_available" });
        if (input.permissionsVersion !== null && current !== input.permissionsVersion) {
          return err({ code: "permissions_changed", current });
        }
        asked = (await listSuggestedTools(tx, auth, input)).find((each) => each.name.toLowerCase() === name);
        if (!asked) return err({ code: "not_available" });
        const open = await findOpenOrDeclinedRequest(tx, auth, { agentId: input.agentId, toolId: asked.id });
        return open === undefined ? ok(undefined) : err({ code: open });
      },
      change: async (tx) => {
        if (!asked) throw new Error("A request for a Tool was written without its Tool");
        const written = await insertToolRequest(tx, auth, {
          id: toolRequestId,
          roomId: input.roomId,
          agentId: input.agentId,
          toolId: asked.id,
          reason: input.reason.trim().slice(0, REASON_MAX),
          now,
        });
        return written ? ok(undefined) : err({ code: "pending" });
      },
    },
  );
  const outcome: ToolRequestOutcome | "permissions_changed" = appended.ok
    ? "requested"
    : appended.error.code === "room_not_found" || appended.error.code === "event_id_conflict"
      ? "not_available"
      : appended.error.code;
  // Ids and the outcome only: the reason is the Room's content (ADR-0014).
  deps.logger.info("tool request", {
    ...logIds(auth, input.agentId),
    roomId: toPublicId("room", input.roomId),
    outcome,
  });
  if (!appended.ok) {
    const { error } = appended;
    return err(
      error.code === "room_not_found" || error.code === "event_id_conflict" ? { code: "not_available" } : error,
    );
  }
  return ok({ outcome: "requested", toolName: asked?.name ?? input.toolName });
}

type DecideError =
  | { code: "tool_request_not_found" }
  | { code: "forbidden" }
  | { code: "tool_request_decided" }
  | { code: "tool_request_unavailable" };

/** Rolls the decision back when the request was decided by someone else under the Room's lock: no version stays. */
class AlreadyDecided extends Error {}

/**
 * #1405: an Owner accepts the request, which gives the agent a new version with the Tool, or declines it; the request,
 * the version and the `tool_request.accepted|declined` commit together. Locks in ADR-0026's order: the workspace row,
 * where the role is read again (`holdCreator`), then the agent's row (`giveAgentTool`), then the Room's (the event),
 * under which the request goes from pending to decided once. Who does not see the request gets `tool_request_not_found`
 * (another workspace, or who does not read its Room or see the Tools); who sees it and is not an Owner, `forbidden`.
 */
export async function decideToolRequest(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger">,
  auth: AuthContext,
  input: { toolRequestId: string; decision: "accept" | "decline" },
): Promise<Result<{ status: "accepted" | "declined" }, DecideError>> {
  const now = deps.clock.now();
  const status = input.decision === "accept" ? ("accepted" as const) : ("declined" as const);
  let decided: Result<{ roomId: string; seq: number; agentId: string }, DecideError>;
  try {
    decided = await deps.db.transaction(async (tx): Promise<typeof decided> => {
      const actor = await holdCreator(tx, auth);
      const request = await findToolRequest(tx, auth, input.toolRequestId);
      if (!actor || !request) return err({ code: "tool_request_not_found" });
      if (!canDecideToolRequest(actor)) {
        const access = await requireRoomAccess({ db: tx, logger: deps.logger }, auth, request.roomId);
        return err(
          canSeeToolRequest({ viewer: actor, readsRoom: access.ok })
            ? { code: "forbidden" }
            : { code: "tool_request_not_found" },
        );
      }
      if (request.status !== "pending") return err({ code: "tool_request_decided" });
      if (status === "accepted") {
        // Read again now: a Tool retired, or moved to a Collection's audience, since the request is not given.
        const record = await findToolRecord(tx, auth, request.toolId);
        if (!record || record.audienceCollectionId !== null) return err({ code: "tool_request_unavailable" });
        const given = await giveAgentTool(tx, { agentTools, agentSkills, agentCollections }, auth, {
          agentId: request.agentId,
          toolId: request.toolId,
          now,
        });
        if (!given.ok) return err({ code: "tool_request_unavailable" });
      }
      const appended = await appendEventIn(
        tx,
        deps,
        auth,
        {
          roomId: request.roomId,
          eventId: nameBasedUuid(`tool_request.decided:${request.id}`),
          type: status === "accepted" ? "tool_request.accepted" : "tool_request.declined",
          author: { type: "system" },
          payload: { toolRequestId: request.id, decidedBy: auth.userId },
        },
        {
          authorize: async (locked) =>
            (await decideToolRequestRow(locked, auth, { toolRequestId: request.id, status, now }))
              ? ok(undefined)
              : err({ code: "tool_request_decided" as const }),
        },
      );
      if (!appended.ok) throw new AlreadyDecided();
      return ok({ roomId: request.roomId, seq: appended.value.event.seq, agentId: request.agentId });
    });
  } catch (error) {
    if (!(error instanceof AlreadyDecided)) throw error;
    decided = err({ code: "tool_request_decided" });
  }
  deps.logger.info("tool request decided", {
    ...logIds(auth),
    toolRequestId: toPublicId("toolRequest", input.toolRequestId),
    outcome: decided.ok ? status : decided.error.code,
  });
  if (!decided.ok) return decided;
  await announceRoomEvent(deps, { roomId: decided.value.roomId, seq: decided.value.seq });
  return ok({ status });
}

/** A request as the card in the Room shows it to who may see it. */
type RoomToolRequestView = {
  id: string;
  agent: { id: string; name: string };
  tool: { id: string; name: string };
  reason: string;
  status: ToolRequestStatus;
  decidedBy: { id: string; name: string } | null;
  createdAt: Date;
};

/**
 * #1405: the requests of a Room, for its card, and whether the person decides them. Who does not read the Room gets
 * `room_not_found`; who reads it and does not see the workspace's Tools by name (`canSeeToolRequest`), nothing.
 */
export async function listRoomToolRequests(
  deps: Pick<Deps, "db" | "logger">,
  auth: AuthContext,
  roomId: string,
): Promise<Result<{ requests: RoomToolRequestView[]; canDecide: boolean }, { code: "room_not_found" }>> {
  const access = await requireRoomAccess(deps, auth, roomId);
  if (!access.ok) return access;
  const viewer = await findCreator(deps.db, auth);
  if (!canSeeToolRequest({ viewer, readsRoom: true })) return ok({ requests: [], canDecide: false });
  const rows = await listRoomToolRequestRows(deps.db, auth, roomId);
  const deciders = rows.flatMap((row) => (row.decidedBy === null ? [] : [row.decidedBy]));
  const names = await findPeopleNames(deps.db, auth, [...new Set(deciders)]);
  return ok({
    requests: rows.map((row) => ({
      id: row.id,
      agent: { id: row.agentId, name: row.agentName },
      tool: { id: row.toolId, name: row.toolName },
      reason: row.reason,
      status: row.status,
      decidedBy: row.decidedBy === null ? null : { id: row.decidedBy, name: names.get(row.decidedBy) ?? "" },
      createdAt: row.createdAt,
    })),
    canDecide: viewer !== undefined && canDecideToolRequest(viewer),
  });
}

/** #1405: the pending requests of the workspace, for Owners in Manage, without the reason; anyone else gets nothing. */
export async function listPendingToolRequests(deps: Pick<Deps, "db">, auth: AuthContext) {
  const viewer = await findCreator(deps.db, auth);
  if (!viewer || !canDecideToolRequest(viewer)) return err({ code: "not_found" as const });
  return ok(await listPendingToolRequestRows(deps.db, auth));
}

const logIds = (auth: AuthContext, agentId?: string) => ({
  ...(agentId === undefined ? {} : { agentId: toPublicId("agent", agentId) }),
  actorId: toPublicId("user", auth.userId),
  workspaceId: toPublicId("workspace", auth.workspaceId),
});
