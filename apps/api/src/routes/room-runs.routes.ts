import {
  DismissRunBody,
  fromPublicId,
  RoomParam,
  RoomRunParam,
  type RunsNeedingAttentionResponse,
  toPublicId,
} from "@agora/contracts";
import { type Deps, dismissRun, listRunsNeedingAttention, type RunNeedingAttention } from "@agora/domain";
import { Hono } from "hono";
import type { WorkspaceEnv } from "../http/middlewares/session.ts";
import { problem } from "../http/problem.ts";
import { validate } from "../http/validate.ts";
import { dismissRunProblem, NOT_FOUND } from "./rooms.problems.ts";

const toRunNeedingAttentionDto = (run: RunNeedingAttention): RunsNeedingAttentionResponse["runs"][number] => {
  const ids = {
    runId: toPublicId("run", run.runId),
    agentId: toPublicId("agent", run.agentId),
    triggerSeq: run.triggerSeq,
    requestedBy: toPublicId("user", run.requestedBy),
  };
  return run.status === "limit_reached"
    ? { ...ids, status: run.status, reason: run.reason }
    : { ...ids, status: run.status, reason: run.reason };
};

/**
 * The runs of a Room that stopped at a limit or failed (#20): the ones whose line the Room still shows, and the
 * dismissal of that line. Mounted only by `roomRoutes`, behind its session and workspace check.
 */
export const roomRunRoutes = (deps: Deps) =>
  new Hono<WorkspaceEnv>()
    .get("/:roomId/runs/attention", validate("param", RoomParam), async (c) => {
      const result = await listRunsNeedingAttention({ ...deps, logger: c.get("logger") }, c.get("auth"), {
        roomId: fromPublicId("room", c.req.valid("param").roomId) ?? "",
      });
      if (!result.ok) return problem(c, NOT_FOUND);
      const body: RunsNeedingAttentionResponse = { runs: result.value.map(toRunNeedingAttentionDto) };
      return c.json(body, 200);
    })
    .post(
      "/:roomId/runs/:runId/dismiss",
      validate("param", RoomRunParam),
      validate("json", DismissRunBody),
      async (c) => {
        const param = c.req.valid("param");
        const result = await dismissRun({ ...deps, logger: c.get("logger") }, c.get("auth"), {
          roomId: fromPublicId("room", param.roomId) ?? "",
          runId: fromPublicId("run", param.runId) ?? "",
          eventId: c.req.valid("json").eventId,
        });
        if (!result.ok) return problem(c, dismissRunProblem(result.error));
        // The line is gone for everyone, whether this call dismissed it or an earlier one did.
        return c.body(null, 204);
      },
    );
