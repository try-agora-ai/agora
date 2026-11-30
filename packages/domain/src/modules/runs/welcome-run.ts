import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext, WorkspaceScope } from "../../platform/auth-context.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { errorFields } from "../../platform/logger.ts";
import { err } from "../../platform/result.ts";
import { holdAgentRow } from "../agents/index.ts";
import { findActiveRole, holdActiveRole } from "../identity/index.ts";
import { appendEvent, type RoomNotFound } from "../rooms/index.ts";
import { logRunCreated, queuedRun, type WelcomeRefusal } from "./queue-runs.ts";

type WelcomeDeps = Pick<Deps, "db" | "redis" | "clock" | "logger" | "runLauncher" | "billing">;

/** #1411 (ADR-0171): how a welcome ended: its run queued, or why nobody was greeted. The counter's `outcome`. */
export type WelcomeOutcome = "queued" | "not_a_member" | "room_archived" | WelcomeRefusal["code"];

/**
 * #1411 (ADR-0171): the lead agent `agentId` of a team Room greets `userId`, who entered it at `triggerSeq` (their
 * `member.added`, or the lead's `agent.added` for whoever created the Room), by a run of its own that the person asks
 * for: the checks of any run (they still read the Room, the agent is still in it) hold before the model and at the post.
 * Under the Room's lock, in one transaction, the welcome is decided again (`queuedRun`'s `welcome`), the mark, the run
 * and its queued event are written, and its credits reserved; refused, nothing is written. After the commit the run is
 * launched; a launch lost is launched again by the worker's sweep (ADR-0034).
 */
export async function queueWelcomeRun(
  deps: WelcomeDeps,
  scope: WorkspaceScope,
  input: { roomId: string; userId: string; agentId: string; triggerSeq: number; firstTask: string | null },
): Promise<WelcomeOutcome> {
  const role = await findActiveRole(deps.db, { ...scope, userId: input.userId, role: "member" }, input.userId);
  if (role === null) return "not_a_member";
  const auth: AuthContext = { workspaceId: scope.workspaceId, userId: input.userId, role };
  // ADR-0151: the credits are decided and reserved at one instant, as for a Routine's message.
  const at = deps.clock.now();
  const pinned = { ...deps, clock: { now: () => at } };
  let held: Awaited<ReturnType<typeof holdActiveRole>> = null;
  const { event, steps, admission } = queuedRun(
    pinned,
    auth,
    {
      roomId: input.roomId,
      triggerSeq: input.triggerSeq,
      agentIds: [input.agentId],
      welcome: { firstTask: input.firstTask },
    },
    input.agentId,
  );
  const outcome = await appendEvent<
    | { code: "agent_not_found" | "not_room_admin" | "room_archived" | "called_only" | "agent_queue_full" }
    | WelcomeRefusal
    | { code: "not_a_member" }
    | RoomNotFound
  >(pinned, auth, event, {
    ...steps,
    // ADR-0026: the person's membership of the workspace, held before the Room's lock, so a removal finishes first.
    before: async (tx: Tx) => {
      held = await holdActiveRole(tx, auth, input.userId);
      // ADR-0026: the lead's row, after the workspace's and before the Room's: an archive in progress finishes first.
      await holdAgentRow(tx, auth, input.agentId);
    },
    authorize: async (tx: Tx) => (held === null ? err({ code: "not_a_member" as const }) : steps.authorize(tx)),
  });
  if (!outcome.ok) {
    switch (outcome.error.code) {
      case "room_not_found":
      case "not_room_admin":
      case "not_a_member":
        return "not_a_member";
      case "room_archived":
        return "room_archived";
      case "agent_not_found":
        return "no_lead";
      case "not_a_team_room":
      case "switched_off":
      case "no_lead":
      case "already_welcomed":
      case "no_credits":
        return outcome.error.code;
      case "called_only":
      case "agent_queue_full":
      case "event_id_conflict":
        throw new Error(`A welcome's run was refused: ${outcome.error.code}`);
      default:
        return assertNever(outcome.error);
    }
  }
  // The person's welcome is checked under the lock before a resend is looked up: a resend is a welcome already given.
  if (outcome.value.resent) return "already_welcomed";
  const queued = outcome.value.event;
  if (queued.type !== "run.state_changed") throw new Error("The queued event of a welcome has another type");
  // A welcome is admitted, or refused with nothing written, in `authorize` (`admitWelcome`).
  if (admission.refused !== undefined) throw new Error("A welcome was refused at its admission after it was written");
  const runId = queued.payload.runId;
  logRunCreated(deps.logger, input.roomId, { runId, agentId: input.agentId, created: true, status: "queued" });
  try {
    await deps.runLauncher.launch({
      runId,
      roomId: input.roomId,
      agentId: input.agentId,
      workspaceId: scope.workspaceId,
      requestedBy: input.userId,
      role,
    });
  } catch (error) {
    deps.logger.warn("run launch failed", {
      runId: toPublicId("run", runId),
      roomId: toPublicId("room", input.roomId),
      ...errorFields(error),
    });
  }
  return "queued";
}

function assertNever(value: never): never {
  throw new Error(`Unexpected refusal: ${JSON.stringify(value)}`);
}
