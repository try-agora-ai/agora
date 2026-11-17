import {
  type ActiveCallResponse,
  CallParam,
  type CallResponse,
  fromPublicId,
  type RoomCallListing,
  type RoomCallResponse,
  type RoomCallsResponse,
  RoomParam,
  StartCallBody,
  toPublicId,
} from "@agora/contracts";
import {
  type CallListing,
  type CallPage,
  type CallView,
  type Deps,
  endCall,
  getActiveCall,
  getRoomCall,
  listRoomCalls,
  startCall,
} from "@agora/domain";
import { Hono } from "hono";
import type { WorkspaceEnv } from "../http/middlewares/session.ts";
import { problem } from "../http/problem.ts";
import { validate } from "../http/validate.ts";
import { NOT_FOUND, ROOM_ARCHIVED } from "./rooms.problems.ts";

const toCallDto = (call: CallView): CallResponse => ({
  callId: toPublicId("call", call.callId),
  roomId: toPublicId("room", call.roomId),
  state: call.state,
  startedAt: call.startedAt.toISOString(),
  agents: call.agents.map((agent) => ({
    agentId: toPublicId("agent", agent.agentId),
    name: agent.name,
    state: agent.state,
    silencedUntil: agent.silencedUntil?.toISOString() ?? null,
    handRaised: agent.handRaised,
  })),
});

const toListingDto = (call: CallListing): RoomCallListing => ({
  callId: toPublicId("call", call.callId),
  state: call.state,
  title: call.title,
  startedAt: call.startedAt.toISOString(),
  endedAt: call.endedAt?.toISOString() ?? null,
  scheduledFor: call.scheduledFor?.toISOString() ?? null,
  agents: call.agents.map((agent) => ({ agentId: toPublicId("agent", agent.agentId), name: agent.name })),
  lines: call.lines,
  hasSummary: call.hasSummary,
});

const toPageDto = (call: CallPage): RoomCallResponse => ({
  ...toListingDto(call),
  transcript: call.transcript.map((line) => ({
    seq: line.seq,
    speaker: {
      name: line.speaker.name,
      ...(line.speaker.userId !== undefined && { userId: toPublicId("user", line.speaker.userId) }),
    },
    text: line.text,
    createdAt: line.createdAt.toISOString(),
  })),
  summary:
    call.summary === null
      ? null
      : { seq: call.summary.seq, agentId: toPublicId("agent", call.summary.agentId), text: call.summary.text },
  notes:
    call.notes === null
      ? null
      : {
          summary: call.notes.summary,
          decisions: call.notes.decisions,
          tasks: call.notes.tasks.map((task) => ({ title: task.title, owner: task.owner, due: task.due })),
          openQuestions: call.notes.openQuestions,
        },
});

const FORBIDDEN = {
  status: 403,
  code: "forbidden",
  title: "Not allowed",
  detail: "Only an admin of the Room can bring agents to a call.",
} as const;

/**
 * #1043: a Google Meet call of the Room: "Add agent to call", the call in progress, and its end. Mounted only by
 * `roomRoutes`, behind its session and workspace check.
 */
export const roomCallRoutes = (deps: Deps) =>
  new Hono<WorkspaceEnv>()
    // #1070: calls are off for the launch. Without a meeting bot no call can be, so its routes do not exist either.
    .use("/:roomId/calls/*", async (c, next) => {
      if (deps.calls === undefined) return problem(c, NOT_FOUND);
      await next();
    })
    .post("/:roomId/calls", validate("param", RoomParam), validate("json", StartCallBody), async (c) => {
      const body = c.req.valid("json");
      const result = await startCall({ ...deps, logger: c.get("logger") }, c.get("auth"), {
        roomId: fromPublicId("room", c.req.valid("param").roomId) ?? "",
        meetingUrl: body.meetingUrl,
        agentIds: body.agentIds.map((agentId) => fromPublicId("agent", agentId) ?? ""),
        eventId: body.eventId,
      });
      if (!result.ok) {
        switch (result.error.code) {
          case "room_not_found":
          case "agent_not_found":
            return problem(c, NOT_FOUND);
          case "room_archived":
            return problem(c, ROOM_ARCHIVED);
          case "forbidden":
            return problem(c, FORBIDDEN);
          case "call_in_progress":
            return problem(c, {
              status: 409,
              code: "call_in_progress",
              title: "Call in progress",
              detail: "This Room is already in a call. End it before starting another.",
            });
          case "calls_unavailable":
            return problem(c, {
              status: 503,
              code: "calls_unavailable",
              title: "Calls unavailable",
              detail: "Agents cannot join calls on this server.",
            });
          case "event_id_conflict":
            return problem(c, { status: 409, code: "event_id_conflict", title: "Event id conflict" });
          default:
            throw new Error(`Unknown start call error: ${JSON.stringify(result.error satisfies never)}`);
        }
      }
      return c.json(toCallDto(result.value), 201);
    })
    // #1043: the Room's Meetings: its calls, and one call's transcript and summary.
    .get("/:roomId/calls", validate("param", RoomParam), async (c) => {
      const result = await listRoomCalls(
        { ...deps, logger: c.get("logger") },
        c.get("auth"),
        fromPublicId("room", c.req.valid("param").roomId) ?? "",
      );
      if (!result.ok) return problem(c, NOT_FOUND);
      const body: RoomCallsResponse = { calls: result.value.map(toListingDto) };
      return c.json(body, 200);
    })
    .get("/:roomId/calls/active", validate("param", RoomParam), async (c) => {
      const result = await getActiveCall(
        { ...deps, logger: c.get("logger") },
        c.get("auth"),
        fromPublicId("room", c.req.valid("param").roomId) ?? "",
      );
      if (!result.ok) return problem(c, NOT_FOUND);
      const body: ActiveCallResponse = { call: result.value === null ? null : toCallDto(result.value) };
      return c.json(body, 200);
    })
    // After `/calls/active`, which a call's id would otherwise take.
    .get("/:roomId/calls/:callId", validate("param", CallParam), async (c) => {
      const param = c.req.valid("param");
      const result = await getRoomCall({ ...deps, logger: c.get("logger") }, c.get("auth"), {
        roomId: fromPublicId("room", param.roomId) ?? "",
        callId: fromPublicId("call", param.callId) ?? "",
      });
      if (!result.ok) return problem(c, NOT_FOUND);
      return c.json(toPageDto(result.value), 200);
    })
    .delete("/:roomId/calls/:callId", validate("param", CallParam), async (c) => {
      const param = c.req.valid("param");
      const result = await endCall({ ...deps, logger: c.get("logger") }, c.get("auth"), {
        roomId: fromPublicId("room", param.roomId) ?? "",
        callId: fromPublicId("call", param.callId) ?? "",
      });
      if (!result.ok) return problem(c, result.error.code === "forbidden" ? FORBIDDEN : NOT_FOUND);
      return c.json(toCallDto(result.value), 200);
    });
