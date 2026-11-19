import {
  fromPublicId,
  RUNS_CURSOR,
  toPublicId,
  WorkspaceRunParam,
  type WorkspaceRunResponse,
  WorkspaceRunsQuery,
  type WorkspaceRunsResponse,
} from "@agora/contracts";
import {
  type Deps,
  getWorkspaceRun,
  listWorkspaceRuns,
  type WorkspaceRun,
  type WorkspaceRunDetail,
} from "@agora/domain";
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
  modelFailureReason: run.modelFailureReason,
  createdAt: run.createdAt.toISOString(),
  startedAt: run.startedAt?.toISOString() ?? null,
  finishedAt: run.finishedAt?.toISOString() ?? null,
  durationMs: run.durationMs,
  activeMs: run.activeMs,
  steps: run.steps,
  inputTokens: run.inputTokens,
  outputTokens: run.outputTokens,
  costMicroUsd: run.costMicroUsd,
  retryOf: run.retryOf === null ? null : toPublicId("run", run.retryOf),
  retriedBy: run.retriedBy === null ? null : toPublicId("run", run.retriedBy),
  gate: run.gate,
  checker: run.checker,
  waitingForAccount: run.waitingForAccount,
});

const GATE_DECISIONS = { "gate.released": "released", "gate.redone": "redone", "gate.held": "held" } as const;
const CHECKER_VERDICTS = {
  "output_check.passed": "passed",
  "output_check.flagged": "flagged",
  "output_check.failed": "failed",
} as const;

/** #311: the run's detail; codes, times and scores only, as the log of audit keeps them (ADR-0014). */
const toWorkspaceRunResponse = ({ run, gate, checker }: WorkspaceRunDetail): WorkspaceRunResponse => ({
  run: toWorkspaceRunDto(run),
  gate: gate.map((entry) => ({
    decision: GATE_DECISIONS[entry.type],
    reason: entry.reason,
    at: entry.createdAt.toISOString(),
  })),
  checker:
    checker === null
      ? null
      : {
          verdict: CHECKER_VERDICTS[checker.type],
          score: checker.score,
          failure: checker.reason,
          at: checker.createdAt.toISOString(),
        },
});

/** The `before` of the query as the domain reads it; the contract already checked its shape. */
function cursorOf(before: string | undefined): { createdAt: Date; id: string } | undefined {
  const match = before === undefined ? null : RUNS_CURSOR.exec(before);
  if (!match?.[1] || !match[2]) return undefined;
  return { createdAt: new Date(match[1]), id: fromPublicId("run", match[2]) ?? "" };
}

const optionalDate = (iso: string | undefined) => (iso === undefined ? undefined : new Date(iso));

/** The Owner's Runs, in Manage (#22), and #311 the detail of one of them. */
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
        decision: query.decision,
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
    })
    // #311: anyone who is not an Owner of the run's workspace finds no run, as for one that does not exist.
    .get("/:runId", validate("param", WorkspaceRunParam), async (c) => {
      const runId = fromPublicId("run", c.req.valid("param").runId) ?? "";
      const result = await getWorkspaceRun(deps, c.get("auth"), { runId });
      if (!result.ok) return problem(c, { status: 404, code: "not_found", title: "Not found" });
      return c.json(toWorkspaceRunResponse(result.value), 200);
    });
