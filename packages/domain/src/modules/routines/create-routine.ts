import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { errorFields } from "../../platform/logger.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { findAgentSummaries } from "../agents/index.ts";
import { canCreateRoutine } from "../policy/index.ts";
import { listRoomAgentIds, requireRoomAccess } from "../rooms/index.ts";
import { type RoutineView, toRoutineViews } from "./routine-view.ts";
import { insertRoutine, type RoutineRecord, type RoutineTriggerRecord } from "./routines.repo.ts";
import { newWebhookToken } from "./webhook-token.ts";

export type RoutineTargetError = { code: "room_not_found" } | { code: "routine_target_unavailable" };

type ScheduleDeps = Pick<Deps, "routineScheduler" | "logger">;

/**
 * ADR-0117: puts the Routine's schedule as the Postgres has it. A schedule that could not be saved is logged and put
 * back by the Run Worker's sweep (`syncRoutineSchedules`): the Routine is stored either way, as a run whose launch
 * failed is (ADR-0034).
 */
export async function saveSchedule(deps: ScheduleDeps, routine: RoutineRecord): Promise<void> {
  if (routine.trigger.type !== "schedule") return;
  try {
    await deps.routineScheduler.save({
      routineId: routine.id,
      workspaceId: routine.workspaceId,
      cron: routine.trigger.cron,
      timezone: routine.trigger.timezone,
      paused: routine.status !== "active",
    });
  } catch (error) {
    deps.logger.warn("routine schedule save failed", {
      routineId: toPublicId("routine", routine.id),
      ...errorFields(error),
    });
  }
}

/**
 * ADR-0117: whoever may ask the agent in the Room themselves may have a Routine ask it (`canCreateRoutine`). A Room
 * they do not read is not found; one they read where the agent cannot be asked is `routine_target_unavailable`.
 */
export async function checkRoutineTarget(
  deps: Pick<Deps, "db" | "logger">,
  auth: AuthContext,
  target: { roomId: string; agentId: string },
): Promise<Result<undefined, RoutineTargetError>> {
  const access = await requireRoomAccess(deps, auth, target.roomId);
  if (!access.ok) return access;
  const inRoom = await listRoomAgentIds(deps.db, auth, target.roomId);
  const agents = await findAgentSummaries(deps.db, auth, [target.agentId]);
  const agentAvailable = inRoom.includes(target.agentId) && agents.get(target.agentId)?.archived === false;
  if (canCreateRoutine(auth, { ...access.value, agentAvailable })) return ok(undefined);
  // An Owner who only reads the Room cannot ask its agents either; the Room exists for them, so it is not a 404.
  return err({ code: "routine_target_unavailable" });
}

/**
 * ADR-0117: a new Routine, active. One on a webhook gets its token here, answered once (`webhookToken`) and stored
 * only as its hash.
 */
export async function createRoutine(
  deps: Pick<Deps, "db" | "logger" | "clock" | "routineScheduler">,
  auth: AuthContext,
  input: { name: string; agentId: string; roomId: string; instructions: string; trigger: RoutineTriggerRecord },
): Promise<Result<{ routine: RoutineView; webhookToken: string | null }, RoutineTargetError>> {
  const target = await checkRoutineTarget(deps, auth, input);
  if (!target.ok) return target;
  const now = deps.clock.now();
  const webhook = input.trigger.type === "webhook" ? newWebhookToken() : undefined;
  const routine = await insertRoutine(deps.db, auth, {
    id: uuidv7(now),
    name: input.name,
    agentId: input.agentId,
    roomId: input.roomId,
    instructions: input.instructions,
    trigger: input.trigger,
    webhookTokenHash: webhook?.hash ?? null,
    now,
  });
  await saveSchedule(deps, routine);
  const [view] = await toRoutineViews(deps, auth, [routine]);
  if (!view) throw new Error("a routine just created has no view");
  return ok({ routine: view, webhookToken: webhook?.token ?? null });
}
