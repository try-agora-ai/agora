import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { canDismissRun } from "../policy/index.ts";
import { appendEvent, type RoomNotFound, requireRoomAccess } from "../rooms/index.ts";
import { findRun, markRunDismissed } from "./runs.repo.ts";

type DismissRunError =
  | RoomNotFound
  | { code: "run_not_found" }
  | { code: "cannot_dismiss_run" }
  | { code: "run_not_dismissable" }
  | { code: "event_id_conflict" };

/**
 * Dismisses, for everyone in the Room, the line of a run that stopped at a limit or failed (#20): `run.dismissed` by
 * who did it, and the run marked, in one transaction under the Room's lock. Only who asked for the run and the
 * Room's admins may (`canDismissRun`). The same `eventId` again, or a run someone dismissed already, writes nothing
 * and answers `dismissed: false`. A run that ended done has no line to dismiss.
 */
export async function dismissRun(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger">,
  auth: AuthContext,
  input: { roomId: string; runId: string; eventId: string },
): Promise<Result<{ dismissed: boolean }, DismissRunError>> {
  const run = await findRun(deps.db, auth, input.runId);
  if (!run || run.roomId !== input.roomId) {
    // A run that is not of this Room reads the same as one that does not exist, once the Room itself may be read.
    const access = await requireRoomAccess(deps, auth, input.roomId);
    return access.ok ? err({ code: "run_not_found" }) : access;
  }
  const outcome = await appendEvent<DismissRunError | { code: "run_already_dismissed" }>(
    deps,
    auth,
    {
      roomId: input.roomId,
      eventId: input.eventId,
      type: "run.dismissed",
      author: { type: "user", id: auth.userId },
      payload: { runId: run.id, agentId: run.agentId },
    },
    {
      // ADR-0030: the permission comes first under the lock, with the role the person has in the Room now.
      authorize: async (tx) => {
        const access = await requireRoomAccess({ db: tx, logger: deps.logger }, auth, input.roomId);
        if (!access.ok) return access;
        return canDismissRun(auth, { ...access.value, requestedBy: run.requestedBy })
          ? ok(undefined)
          : err({ code: "cannot_dismiss_run" });
      },
      change: async (tx) => {
        if (await markRunDismissed(tx, auth, { roomId: input.roomId, runId: run.id, at: deps.clock.now() })) {
          return ok(undefined);
        }
        const current = await findRun(tx, auth, run.id);
        const hadLine =
          current?.status === "limit_reached" ||
          current?.status === "failed" ||
          (current?.status === "cancelled" && current.outcome === "nothing_posted");
        return hadLine ? err({ code: "run_already_dismissed" }) : err({ code: "run_not_dismissable" });
      },
    },
  );
  if (!outcome.ok) {
    // Two people dismissing at once, or one after the other: the line is gone for everyone either way.
    if (outcome.error.code === "run_already_dismissed") return ok({ dismissed: false });
    return err(outcome.error);
  }
  if (!outcome.value.resent) {
    // ADR-0014: ids only.
    deps.logger.info("run dismissed", {
      runId: toPublicId("run", run.id),
      roomId: toPublicId("room", run.roomId),
      userId: toPublicId("user", auth.userId),
    });
  }
  return ok({ dismissed: !outcome.value.resent });
}
