import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { errorFields } from "../../platform/logger.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { canEditRoutine, canManageRoutine } from "../policy/index.ts";
import { saveSchedule } from "./create-routine.ts";
import { type RoutineView, toRoutineViews } from "./routine-view.ts";
import { findRoutine, type RoutineRecord, updateRoutine } from "./routines.repo.ts";
import { newWebhookToken } from "./webhook-token.ts";

export type RoutineNotFound = { code: "routine_not_found" };

type ManageDeps = Pick<Deps, "db" | "logger" | "clock" | "routineScheduler">;

/** The Routine when the caller may act on it by `can`; otherwise not found, as one that does not exist (404). */
export async function requireRoutine(
  deps: Pick<Deps, "db">,
  auth: AuthContext,
  routineId: string,
  can: (actor: AuthContext, routine: RoutineRecord) => boolean = canManageRoutine,
): Promise<Result<RoutineRecord, RoutineNotFound>> {
  const routine = await findRoutine(deps.db, auth, routineId);
  if (!routine || !can(auth, routine)) return err({ code: "routine_not_found" });
  return ok(routine);
}

async function viewOf(deps: ManageDeps, auth: AuthContext, routine: RoutineRecord | undefined) {
  if (!routine) return err({ code: "routine_not_found" } as const);
  const [view] = await toRoutineViews(deps, auth, [routine]);
  if (!view) throw new Error("a routine has no view");
  return ok(view);
}

/** ADR-0123: its creator changes its name, its instructions or, on a schedule, when it fires. */
export async function editRoutine(
  deps: ManageDeps,
  auth: AuthContext,
  routineId: string,
  input: {
    name?: string | undefined;
    instructions?: string | undefined;
    schedule?: { cron: string; timezone: string } | undefined;
  },
): Promise<Result<RoutineView, RoutineNotFound | { code: "not_a_schedule" }>> {
  const found = await requireRoutine(deps, auth, routineId, canEditRoutine);
  if (!found.ok) return found;
  // A webhook has no schedule to change.
  if (input.schedule && found.value.trigger.type !== "schedule") return err({ code: "not_a_schedule" });
  const updated = await updateRoutine(deps.db, auth, routineId, {
    ...(input.name !== undefined && { name: input.name }),
    ...(input.instructions !== undefined && { instructions: input.instructions }),
    ...(input.schedule && { cron: input.schedule.cron, timezone: input.schedule.timezone }),
    now: deps.clock.now(),
  });
  if (updated && input.schedule) await saveSchedule(deps, updated);
  return viewOf(deps, auth, updated);
}

/** ADR-0123: paused by a person, it fires nothing, by its schedule or its webhook, until someone resumes it. */
export async function pauseRoutine(
  deps: ManageDeps,
  auth: AuthContext,
  routineId: string,
): Promise<Result<RoutineView, RoutineNotFound>> {
  const found = await requireRoutine(deps, auth, routineId);
  if (!found.ok) return found;
  if (found.value.status === "paused") return viewOf(deps, auth, found.value);
  const updated = await updateRoutine(deps.db, auth, routineId, {
    status: "paused",
    pausedReason: "manual",
    now: deps.clock.now(),
  });
  if (updated) await saveSchedule(deps, updated);
  return viewOf(deps, auth, updated);
}

/** ADR-0123: active again, with its count of failures in a row starting over from the next firing. */
export async function resumeRoutine(
  deps: ManageDeps,
  auth: AuthContext,
  routineId: string,
): Promise<Result<RoutineView, RoutineNotFound>> {
  const found = await requireRoutine(deps, auth, routineId);
  if (!found.ok) return found;
  const now = deps.clock.now();
  const updated = await updateRoutine(deps.db, auth, routineId, {
    status: "active",
    pausedReason: null,
    resumedAt: now,
    now,
  });
  if (updated) await saveSchedule(deps, updated);
  return viewOf(deps, auth, updated);
}

/** ADR-0123 (ADR-0024): the row and its firings stay; the Routine leaves every list and its schedule is deleted. */
export async function deleteRoutine(
  deps: ManageDeps,
  auth: AuthContext,
  routineId: string,
): Promise<Result<undefined, RoutineNotFound>> {
  const found = await requireRoutine(deps, auth, routineId);
  if (!found.ok) return found;
  const now = deps.clock.now();
  await updateRoutine(deps.db, auth, routineId, { status: "deleted", pausedReason: null, deletedAt: now, now });
  if (found.value.trigger.type === "schedule") {
    try {
      await deps.routineScheduler.remove(routineId);
    } catch (error) {
      // The schedule's next firing finds the Routine deleted and sends nothing; the sweep does not put it back.
      deps.logger.warn("routine schedule removal failed", { ...errorFields(error) });
    }
  }
  return ok(undefined);
}

/** ADR-0123: a new webhook token for its creator; the old one stops working at once. */
export async function replaceWebhookToken(
  deps: ManageDeps,
  auth: AuthContext,
  routineId: string,
): Promise<Result<{ webhookToken: string }, RoutineNotFound>> {
  const found = await requireRoutine(deps, auth, routineId, canEditRoutine);
  if (!found.ok || found.value.trigger.type !== "webhook") return err({ code: "routine_not_found" });
  const { token, hash } = newWebhookToken();
  const updated = await updateRoutine(deps.db, auth, routineId, { webhookTokenHash: hash, now: deps.clock.now() });
  if (!updated) return err({ code: "routine_not_found" });
  return ok({ webhookToken: token });
}
