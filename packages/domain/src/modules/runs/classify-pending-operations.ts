import { createHash } from "node:crypto";
import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import { uuidv7 } from "../../platform/ids.ts";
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

/** How long a worker holds an operation it judges, so another replica of the worker does not judge it too. */
const CLAIM_SECONDS = 60;

/**
 * ADR-0168, on the Run Worker: a page of the operations of the Tools whose name has no verb the rules know, after
 * `after`, judged by the cheap model (or read from its cache) as a write or a sensitive one, and written back while
 * still pending in the revision the judge read. ADR-0154: each call is a usage event `tool_judge` of the operation's
 * workspace, debited, by a key of its own per real call; the workspace's credits are checked before each call, and at
 * most `PER_WORKSPACE` of its operations are judged per pass. One replica of the worker claims an operation before
 * judging it, so two replicas do not pay for the same judgement. A failure, or no
 * credits, leaves the operation pending, sensitive, for a later pass. How many it classified, by source, and where the
 * next pass starts (`undefined`: from the first page again).
 */
export async function classifyPendingOperations(
  deps: SweepDeps,
  after?: string,
): Promise<{ judged: number; cached: number; after: string | undefined }> {
  const pending = await dangerouslyListPendingOperationsAcrossWorkspaces(deps.db, { limit: BATCH, after });
  const counted = { judged: 0, cached: 0 };
  const calls = new Map<string, number>();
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
      const claim = `tool-operation-judging:${operation.id}:${operation.revisionId}`;
      if ((await deps.redis.countInWindow(claim, CLAIM_SECONDS)).count !== 1) continue;
      if (!(await hasModelCredits(deps, scope))) continue;
      calls.set(scope.workspaceId, made + 1);
      // ADR-0154: each real call of the judge is its own usage event, written once by this id: a worker that dies after
      // the call and before the answer is kept makes a new call later, with a new id, and both are billed.
      const callId = uuidv7(deps.clock.now());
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
          attempt: callId,
          call: 1,
          model: deps.operationJudge.model,
          usage: judged.usage,
        });
      }
      await deps.redis.putExpiring(key, access, CACHE_TTL_SECONDS);
    }
    const written = await setJudgedOperationAccess(deps.db, scope, {
      id: operation.id,
      revisionId: operation.revisionId,
      access,
    });
    if (written && cached) counted.cached++;
    else if (written) counted.judged++;
  }
  return { ...counted, after: pending.length === BATCH ? pending.at(-1)?.id : undefined };
}
