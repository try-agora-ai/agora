import {
  fromPublicId,
  RUNS_CURSOR,
  toPublicId,
  WorkspaceRunsQuery,
  type WorkspaceRunsResponse,
} from "@agora/contracts";
import { type Deps, listWorkspaceRuns, type WorkspaceRun } from "@agora/domain";
import { factory } from "../http/factory.ts";
import { requireSession, requireWorkspace } from "../http/middlewares/session.ts";
import { problem } from "../http/problem.ts";
import { validate } from "../http/validate.ts";

const OWNERS_ONLY = {
  status: 403,
  code: "forbidden",
  title: "Forbidden",
  detail: "Only workspace Owners see the runs of the workspace.",
} as const;

const toWorkspaceRunDto = (run: WorkspaceRun): WorkspaceRunsResponse["runs"][number] => ({
  id: toPublicId("run", run.id),
  roomId: toPublicId("room", run.roomId),
  roomName: run.roomName,
  agentId: toPublicId("agent", run.agentId),
  agentName: run.agentName,
  agentVersion: run.agentVersion,
  model: run.model,
  requestedBy: toPublicId("user", run.requestedBy),
  requesterName: run.requesterName,
  status: run.status,
  outcome: run.outcome,
  createdAt: run.createdAt.toISOString(),
  finishedAt: run.finishedAt?.toISOString() ?? null,
  durationMs: run.durationMs,
  activeMs: run.activeMs,
  steps: run.steps,
  inputTokens: run.inputTokens,
  outputTokens: run.outputTokens,
  costMicroUsd: run.costMicroUsd,
  retryOf: run.retryOf === null ? null : toPublicId("run", run.retryOf),
  retriedBy: run.retriedBy === null ? null : toPublicId("run", run.retriedBy),
});

/** The `before` of the query as the domain reads it; the contract already checked its shape. */
function cursorOf(before: string | undefined): { createdAt: Date; id: string } | undefined {
  const match = before === undefined ? null : RUNS_CURSOR.exec(before);
  if (!match?.[1] || !match[2]) return undefined;
  return { createdAt: new Date(match[1]), id: fromPublicId("run", match[2]) ?? "" };
}

const optionalDate = (iso: string | undefined) => (iso === undefined ? undefined : new Date(iso));

/** The Owner's Runs, in Manage (#22). */
export const runRoutes = (deps: Deps) =>
  factory
    .createApp()
    .use(requireSession(deps), requireWorkspace)
    .get("/", validate("query", WorkspaceRunsQuery), async (c) => {
      const query = c.req.valid("query");
      const result = await listWorkspaceRuns(deps, c.get("auth"), {
        from: optionalDate(query.from),
        to: optionalDate(query.to),
        roomId: query.roomId === undefined ? undefined : fromPublicId("room", query.roomId),
        agentId: query.agentId === undefined ? undefined : fromPublicId("agent", query.agentId),
        status: query.status,
        before: cursorOf(query.before),
        limit: query.limit,
      });
      if (!result.ok) return problem(c, OWNERS_ONLY);
      const { runs, next, total } = result.value;
      const body: WorkspaceRunsResponse = {
        runs: runs.map(toWorkspaceRunDto),
        next: next === null ? null : `${next.createdAt.toISOString()}_${toPublicId("run", next.id)}`,
        total,
      };
      return c.json(body, 200);
    });
