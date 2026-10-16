import { toPublicId } from "@agora/contracts";
import { sql } from "drizzle-orm";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { ok, type Result } from "../../platform/result.ts";
import { findLastOwnerOpening, insertOwnerOpening } from "./audit.repo.ts";
import { type RoomAccess, type RoomNotFound, requireRoomAccess } from "./require-room-access.ts";

/**
 * Whether an opening repeats the last one recorded: it came less than `windowMs` after it. Reconnecting, reloading the
 * page and scrolling the history all read the Room again; inside the window they are the same reading session (#21).
 * A last opening dated after `now`, by the clock of another instance, also repeats it.
 */
export function isRepeatOpening(last: Date | null, now: Date, windowMs: number): boolean {
  return last !== null && now.getTime() - last.getTime() < windowMs;
}

/**
 * Records in the log of audit that an Owner opened a Room they are not a member of, unless they opened it inside the
 * window (`deps.ownerOpeningWindowMs`). Two readings at once record one entry: the transaction takes a lock of the
 * (Owner, Room) pair before reading the last entry. It is an advisory lock, not a row lock, so it stays out of the
 * order of locks of ADR-0026: nothing else is locked in this transaction.
 */
async function recordOwnerOpening(
  deps: Pick<Deps, "db" | "clock" | "logger" | "ownerOpeningWindowMs">,
  auth: AuthContext,
  roomId: string,
): Promise<void> {
  const now = deps.clock.now();
  const recorded = await deps.db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`owner-opening:${auth.userId}:${roomId}`}, 0))`,
    );
    if (isRepeatOpening(await findLastOwnerOpening(tx, auth, roomId), now, deps.ownerOpeningWindowMs)) return false;
    await insertOwnerOpening(tx, auth, { id: uuidv7(now), roomId, createdAt: now });
    return true;
  });
  // The source of the counter of openings by Owner (#21): ids only, nothing of the Room's content (ADR-0014).
  if (recorded) {
    deps.logger.info("owner room opened", {
      roomId: toPublicId("room", roomId),
      workspaceId: toPublicId("workspace", auth.workspaceId),
      userId: toPublicId("user", auth.userId),
    });
  }
}

/**
 * The check of every reading of a Room (opening it, a page of its log, following it): the same as `requireRoomAccess`,
 * and, when the person reads as an Owner without being a member, the opening is recorded (#21).
 */
export async function openRoomForReading(
  deps: Pick<Deps, "db" | "clock" | "logger" | "ownerOpeningWindowMs">,
  auth: AuthContext,
  roomId: string,
): Promise<Result<RoomAccess, RoomNotFound>> {
  const access = await requireRoomAccess(deps, auth, roomId);
  if (!access.ok) return access;
  if (access.value.membership === null) await recordOwnerOpening(deps, auth, roomId);
  return ok(access.value);
}
