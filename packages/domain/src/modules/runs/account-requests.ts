import type { AuthContext } from "../../platform/auth-context.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { completeToolOAuth } from "../library/index.ts";
import { listPendingAccountRequests } from "./approvals.repo.ts";
import { decideApproval } from "./decide-approval.ts";
import { isRunStopped } from "./runs.repo.ts";

type ReturnDeps = Parameters<typeof completeToolOAuth>[0] & Parameters<typeof decideApproval>[0];

/**
 * #626 (ADR-0078): the return of a Tool's OAuth, and for a person's own account, the runs they asked for that wait for
 * it: each request is approved by their connecting, by them, and the run told, so it goes on from the call it paused
 * on. A run that no longer waits (stopped, expired) is left as it is.
 */
export async function completeToolReturn(
  deps: ReturnDeps,
  auth: AuthContext,
  input: Parameters<typeof completeToolOAuth>[2],
): Promise<Awaited<ReturnType<typeof completeToolOAuth>>> {
  const result = await completeToolOAuth(deps, auth, input);
  if (result.ok && result.value.ownAccount) await approveOwnAccountRequests(deps, auth, result.value.toolId);
  return result;
}

async function approveOwnAccountRequests(deps: ReturnDeps, auth: AuthContext, toolId: string): Promise<void> {
  for (const request of await listPendingAccountRequests(deps.db, auth, toolId)) {
    // A run a person stopped ends with its request cancelled; it is not told to go on (#387).
    if (await isRunStopped(deps.db, auth, request.runId)) continue;
    const approved = await decideApproval(
      deps,
      auth,
      {
        roomId: request.roomId,
        approvalId: request.id,
        // ADR-0040: a person's event has an id of its own; only a pending request is approved, once.
        eventId: uuidv7(deps.clock.now()),
        decision: "approve",
      },
      { byConnection: true },
    );
    // Expired, stopped or decided meanwhile: the run goes on as that says; the account stays connected either way.
    if (!approved.ok) deps.logger.info("account request not approved", { outcome: approved.error.code });
  }
}
