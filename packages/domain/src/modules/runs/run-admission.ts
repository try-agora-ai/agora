import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Tx } from "../../platform/db/tx.ts";
import type { Logger } from "../../platform/logger.ts";
import { ok } from "../../platform/result.ts";
import { admitRunIn, type RunRefusal } from "../billing/index.ts";
import { appendEventIn } from "../rooms/index.ts";
import { stateEventId } from "./run-event-id.ts";
import { transitionRun } from "./runs.repo.ts";

type AdmittedRun = { runId: string; roomId: string; agentId: string; triggerSeq: number; requestedBy: string };

/**
 * ADR-0151: the admission of a Run just queued, in the transaction that wrote it, under the Room's lock: it holds the
 * Run's reservation of credits, or, the workspace out of credits (`credit_limit`) or, #1349 (ADR-0152), its plan held
 * (`plan_held`), ends it at once `limit_reached` with that reason and writes that state to the Room, a line of the
 * system that is not the agent's. The message that asked for it stays.
 * The seq of that line and the reason, for the caller to announce and log after the commit; `undefined` when the Run
 * was admitted.
 */
export async function admitQueuedRunIn(
  tx: Tx,
  deps: Pick<Deps, "clock" | "logger" | "billing">,
  auth: AuthContext,
  run: AdmittedRun,
): Promise<{ seq: number; reason: RunRefusal } | undefined> {
  const reason = await admitRunIn(tx, deps, auth, { runId: run.runId, agentId: run.agentId });
  if (reason === null) return undefined;
  const moved = await transitionRun(tx, auth, {
    runId: run.runId,
    from: "queued",
    to: "limit_reached",
    at: deps.clock.now(),
    outcome: reason,
  });
  if (!moved) throw new Error("A Run refused at its admission was not queued");
  const refused = await appendEventIn(
    tx,
    deps,
    auth,
    {
      roomId: run.roomId,
      eventId: stateEventId(run.runId, "limit_reached"),
      type: "run.state_changed",
      author: { type: "system" },
      payload: {
        runId: run.runId,
        agentId: run.agentId,
        triggerSeq: run.triggerSeq,
        status: "limit_reached",
        reason,
        requestedBy: run.requestedBy,
      },
    },
    { authorize: async () => ok(undefined) },
  );
  if (!refused.ok) throw new Error(`A Run's refusal could not be written: ${refused.error.code}`);
  return { seq: refused.value.event.seq, reason };
}

/**
 * ADR-0014: ids and the reason only, after the commit. The sources of the counter of admissions refused by reason and,
 * as for any end, of runs by final state.
 */
export function logRunRefused(
  logger: Logger,
  run: { runId: string; roomId: string; agentId: string },
  reason: RunRefusal,
): void {
  const ids = {
    runId: toPublicId("run", run.runId),
    roomId: toPublicId("room", run.roomId),
    agentId: toPublicId("agent", run.agentId),
  };
  logger.info("run admission refused", { ...ids, reason });
  logger.info("run state changed", { ...ids, status: "limit_reached", outcome: reason });
}
