import { createHash } from "node:crypto";
import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import { errorFields } from "../../platform/logger.ts";
import type {
  ToolOperationClass,
  ToolOperationJudge,
  ToolOperationJudgement,
} from "../../ports/tool-operation-judge.ts";
import { hasModelCredits, recordModelUsage } from "../billing/index.ts";
import { dangerouslyListPendingOperationsAcrossWorkspaces, setJudgedOperationAccess } from "../library/index.ts";

/** How many operations one pass of the sweep reads, how many of them one workspace may have judged, and the timeout. */
const BATCH = 50;
const PER_WORKSPACE = 5;
const JUDGE_TIMEOUT_MS = 15_000;
/** The same name and description classify the same way: the judge's answer is kept 30 days, for every workspace. */
const CACHE_TTL_SECONDS = 30 * 24 * 60 * 60;
const CLASSES: ToolOperationClass[] = ["write", "sensitive"];

/** The cache's key: a hash of what the judge reads, never the text itself. */
const cacheKey = (operation: { name: string; description: string | null }) =>
  `tool-operation-class:${createHash("sha256")
    .update(`${operation.name}\u0000${operation.description ?? ""}`)
    .digest("hex")}`;

type SweepDeps = Pick<Deps, "db" | "redis" | "logger" | "clock" | "billing"> & { operationJudge: ToolOperationJudge };

/**
 * ADR-0168, on the Run Worker: the operations of the Tools whose name has no verb the rules know, judged by the cheap
 * model (or read from its cache) as a write or a sensitive one, and written back unless an Owner corrected one
 * meanwhile. ADR-0154: each call is a usage event `tool_judge` of the operation's workspace, debited; a workspace without
 * credits is not judged, and at most `PER_WORKSPACE` of its operations are per pass. A failure, or no credits, leaves
 * the operation pending, sensitive, for a later pass. How many it classified, by source.
 */
export async function classifyPendingOperations(deps: SweepDeps): Promise<{ judged: number; cached: number }> {
  const pending = await dangerouslyListPendingOperationsAcrossWorkspaces(deps.db, BATCH);
  const counted = { judged: 0, cached: 0 };
  const calls = new Map<string, number>();
  const credits = new Map<string, boolean>();
  for (const operation of pending) {
    // A system pass: the operation's workspace, without impersonating a person (ADR-0116).
    const scope = { workspaceId: operation.workspaceId };
    const key = cacheKey(operation);
    const stored = await deps.redis.get(key);
    let access = CLASSES.find((known) => known === stored);
    const cached = access !== undefined;
    if (access === undefined) {
      const made = calls.get(scope.workspaceId) ?? 0;
      if (made >= PER_WORKSPACE) continue;
      if (!credits.has(scope.workspaceId)) credits.set(scope.workspaceId, await hasModelCredits(deps, scope));
      if (!credits.get(scope.workspaceId)) continue;
      calls.set(scope.workspaceId, made + 1);
      let judged: ToolOperationJudgement;
      try {
        judged = await deps.operationJudge.classify(
          { name: operation.name, description: operation.description },
          { signal: AbortSignal.timeout(JUDGE_TIMEOUT_MS) },
        );
      } catch (error) {
        // ADR-0014: the operation's id, never its name nor its description.
        deps.logger.warn("tool operation not judged", { operationId: operation.id, ...errorFields(error) });
        continue;
      }
      access = judged.access;
      if (judged.usage) {
        await recordModelUsage(deps, scope, {
          source: "tool_judge",
          subject: toPublicId("tool", operation.toolId),
          // The operation's row is judged once while pending: its id is the call's execution.
          attempt: operation.id,
          call: 1,
          model: deps.operationJudge.model,
          usage: judged.usage,
        });
      }
      await deps.redis.putExpiring(key, access, CACHE_TTL_SECONDS);
    }
    if (await setJudgedOperationAccess(deps.db, scope, { id: operation.id, access })) {
      if (cached) counted.cached++;
      else counted.judged++;
    }
  }
  return counted;
}
