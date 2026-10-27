import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { RunOutcome } from "./runs.repo.ts";
import { findWorkspaceRun, sumWorkspaceRuns } from "./workspace-runs.repo.ts";

/** What the metrics count of a finished run (#22): ids, state and what it spent; never anything of the conversation. */
export type FinishedRunReport = {
  workspaceId: string;
  status: "done" | "limit_reached" | "failed" | "cancelled";
  outcome: RunOutcome | null;
  model: string;
  /** From when it was asked for to its end, the wait in its agent's queue included. */
  durationMs: number;
  activeMs: number;
  steps: number;
  inputTokens: number;
  outputTokens: number;
  costMicroUsd: number;
};

const DAY_MS = 86_400_000;

/**
 * A run that just finished, for the metrics (#22), or nothing when it has not finished. It also raises the alert of
 * the workspace's daily cost: once the runs the workspace asked for on the day (UTC) cost `dailyCostAlertMicroUsd`
 * or more, a warning is logged, once a day for each workspace, whichever run crosses it and however many finish at
 * the same time.
 */
export async function reportFinishedRun(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger">,
  auth: AuthContext,
  input: { runId: string; dailyCostAlertMicroUsd: number },
): Promise<FinishedRunReport | undefined> {
  const run = await findWorkspaceRun(deps.db, auth, input.runId);
  if (!run || run.finishedAt === null) return undefined;
  if (run.status === "queued" || run.status === "working" || run.status === "awaiting_approval") return undefined;
  const workspaceId = toPublicId("workspace", auth.workspaceId);
  await alertOnDailyCost(deps, auth, workspaceId, input.dailyCostAlertMicroUsd);
  return {
    workspaceId,
    status: run.status,
    outcome: run.outcome,
    model: run.model,
    // The API stamps when it was asked for and the worker when it ended: two clocks, which may disagree a little.
    durationMs: Math.max(run.finishedAt.getTime() - run.createdAt.getTime(), 0),
    activeMs: run.activeMs,
    steps: run.steps,
    inputTokens: run.inputTokens,
    outputTokens: run.outputTokens,
    costMicroUsd: run.costMicroUsd,
  };
}

async function alertOnDailyCost(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger">,
  auth: AuthContext,
  workspaceId: string,
  thresholdMicroUsd: number,
): Promise<void> {
  const now = deps.clock.now();
  const from = new Date(Math.floor(now.getTime() / DAY_MS) * DAY_MS);
  const to = new Date(from.getTime() + DAY_MS);
  const { costMicroUsd } = await sumWorkspaceRuns(deps.db, auth, { from, to });
  if (costMicroUsd < thresholdMicroUsd) return;
  const day = from.toISOString().slice(0, 10);
  // The first to add the workspace to the day's set raises the alert; the set lasts a day past its own.
  const first = await deps.redis.addToExpiringSet(`run-cost-alert:${day}`, auth.workspaceId, to.getTime(), 2 * DAY_MS);
  if (!first) return;
  // ADR-0014: ids and amounts only. The source of the alert of a workspace's daily cost.
  deps.logger.warn("workspace daily run cost above threshold", {
    workspaceId,
    day,
    costMicroUsd,
    thresholdMicroUsd,
  });
}
