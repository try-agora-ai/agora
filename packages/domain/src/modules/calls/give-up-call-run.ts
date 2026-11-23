import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import { nameBasedUuid } from "../../platform/ids.ts";
import { stopRun } from "../runs/index.ts";
import { starterOf } from "./call-view.ts";
import { findCall } from "./calls.repo.ts";

/**
 * #1043 (voice latency, bug c), #1217: the call stopped waiting for this run's reply, so the run is stopped, as the person who
 * started the call (who asked for it): a run still working holds its agent's one place in the Room's schedule
 * (ADR-0066), and the agent's next turn in the call would wait behind a reply nobody will hear. `stopped` also for a
 * run that had ended already; `skipped` when the call is not this workspace's or its starter can no longer stop it.
 */
export async function giveUpCallRun(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger" | "runLauncher">,
  input: { workspaceId: string; callId: string; runId: string },
): Promise<{ status: "stopped" | "skipped" }> {
  const scope = { workspaceId: input.workspaceId };
  const found = await findCall(deps.db, scope, input.callId);
  if (!found) return { status: "skipped" };
  const auth = await starterOf(deps.db, scope, found);
  if (auth === null) return { status: "skipped" };
  const stopped = await stopRun(deps, auth, {
    roomId: found.roomId,
    runId: input.runId,
    // The same give-up retried finds its own stop.
    eventId: nameBasedUuid(`call.give-up:${found.id}:${input.runId}`),
  });
  const ids = { callId: toPublicId("call", found.id), runId: toPublicId("run", input.runId) };
  if (stopped.ok || stopped.error.code === "run_not_stoppable") {
    deps.logger.info("call run given up", { ...ids, at: deps.clock.now().toISOString() });
    return { status: "stopped" };
  }
  deps.logger.warn("call run not given up", { ...ids, code: stopped.error.code });
  return { status: "skipped" };
}
