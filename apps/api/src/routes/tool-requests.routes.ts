import {
  fromPublicId,
  type PendingToolRequestsResponse,
  RoomParam,
  type RoomToolRequestsResponse,
  ToolRequestDecisionBody,
  type ToolRequestDecisionResponse,
  ToolRequestParam,
  toPublicId,
} from "@agora/contracts";
import { type Deps, decideToolRequest, listPendingToolRequests, listRoomToolRequests } from "@agora/domain";
import { recordToolRequestDecision } from "@agora/telemetry";
import { factory } from "../http/factory.ts";
import { requireSession, requireWorkspace } from "../http/middlewares/session.ts";
import type { ProblemInput } from "../http/problem.ts";
import { problem } from "../http/problem.ts";
import { validate } from "../http/validate.ts";
import { assertNever } from "./rooms.problems.ts";

const NOT_FOUND: ProblemInput<404> = { status: 404, code: "not_found", title: "Not found" };

type DecideError = Extract<Awaited<ReturnType<typeof decideToolRequest>>, { ok: false }>["error"];

function decisionProblem(error: DecideError): ProblemInput<404 | 403 | 409> {
  switch (error.code) {
    case "tool_request_not_found":
      return NOT_FOUND;
    case "forbidden":
      return { status: 403, code: "forbidden", title: "Forbidden", detail: "Only an Owner decides on a Tool request." };
    case "tool_request_decided":
      return {
        status: 409,
        code: "tool_request_decided",
        title: "Already decided",
        detail: "Someone decided this request already.",
      };
    case "tool_request_unavailable":
      return {
        status: 409,
        code: "tool_request_unavailable",
        title: "Tool unavailable",
        detail: "This Tool, or this agent, can no longer be given it. Decline the request instead.",
      };
    default:
      return assertNever(error);
  }
}

/**
 * #1405: an agent's requests for a Tool it lacks: the card of a Room (`/room/:roomId`, for who may see it), the pending
 * ones of the workspace for Owners in Manage (without the reason), and an Owner's decision.
 */
export const toolRequestRoutes = (deps: Deps) =>
  factory
    .createApp()
    .use(requireSession(deps), requireWorkspace)
    .get("", async (c) => {
      const listed = await listPendingToolRequests(deps, c.get("auth"));
      if (!listed.ok) return problem(c, NOT_FOUND);
      const body: PendingToolRequestsResponse = {
        requests: listed.value.map((row) => ({
          id: toPublicId("toolRequest", row.id),
          agent: { id: toPublicId("agent", row.agentId), name: row.agentName },
          tool: { id: toPublicId("tool", row.toolId), name: row.toolName },
          room: { id: toPublicId("room", row.roomId), name: row.roomName },
          createdAt: row.createdAt.toISOString(),
        })),
      };
      return c.json(body, 200);
    })
    .get("/room/:roomId", validate("param", RoomParam), async (c) => {
      const roomId = fromPublicId("room", c.req.valid("param").roomId) ?? "";
      const listed = await listRoomToolRequests({ ...deps, logger: c.get("logger") }, c.get("auth"), roomId);
      if (!listed.ok) return problem(c, NOT_FOUND);
      const body: RoomToolRequestsResponse = {
        canDecide: listed.value.canDecide,
        requests: listed.value.requests.map((request) => ({
          id: toPublicId("toolRequest", request.id),
          seq: request.seq,
          agent: { id: toPublicId("agent", request.agent.id), name: request.agent.name },
          tool: { id: toPublicId("tool", request.tool.id), name: request.tool.name },
          reason: request.reason,
          status: request.status,
          decidedBy: request.decidedBy && {
            id: toPublicId("user", request.decidedBy.id),
            name: request.decidedBy.name,
          },
          createdAt: request.createdAt.toISOString(),
        })),
      };
      return c.json(body, 200);
    })
    .post(
      "/:toolRequestId/decision",
      validate("param", ToolRequestParam),
      validate("json", ToolRequestDecisionBody),
      async (c) => {
        const decided = await decideToolRequest({ ...deps, logger: c.get("logger") }, c.get("auth"), {
          toolRequestId: fromPublicId("toolRequest", c.req.valid("param").toolRequestId) ?? "",
          decision: c.req.valid("json").decision,
        });
        recordToolRequestDecision(decided.ok ? decided.value.status : decided.error.code);
        if (!decided.ok) return problem(c, decisionProblem(decided.error));
        const body: ToolRequestDecisionResponse = { status: decided.value.status };
        return c.json(body, 200);
      },
    );
