import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { errorFields } from "../../platform/logger.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import type { RoomNotFound } from "./require-room-access.ts";
import { announceRoomEvent } from "./room-channel.ts";
import type { NewRoomEvent, RoomEvent } from "./room-event.ts";
import { findEventByEventId, incrementLastSeq, insertEvent, lockRoom } from "./rooms.repo.ts";

/**
 * The only writer of the log of the Room (ADR-0010). In one transaction: lock the Room row, increment its
 * `last_seq` and insert the event with the new value. Sending an `eventId` the Room already has returns the stored
 * event without consuming a seq (`resent: true`). It does not decide permission: the caller already did. A new
 * event is announced on the Room's channel once the transaction has committed, never inside it (ADR-0005).
 *
 * `change`, when given, updates what the event records (the members of the Room) in the same transaction, after
 * the lock and before the seq is taken: it sees the Room as no one else can change it, and a refusal it returns
 * writes nothing. A resend returns the stored event without running it again.
 *
 * `before`, when given, runs first in the same transaction, before the Room is locked: it takes the locks that
 * come before a Room's (ADR-0026, order of locks).
 */
export async function appendEvent<E extends { code: string } = never>(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger">,
  auth: AuthContext,
  input: NewRoomEvent,
  change?: (tx: Tx) => Promise<Result<void, E>>,
  before?: (tx: Tx) => Promise<void>,
): Promise<Result<{ event: RoomEvent; resent: boolean }, RoomNotFound | E>> {
  // ADR-0014: ids, type and timings only; the payload is Room content and stays out of the logs.
  const ids = { roomId: toPublicId("room", input.roomId), eventId: input.eventId, type: input.type };
  const startedAt = performance.now();
  let lockWaitMs = 0;
  let outcome: Result<{ event: RoomEvent; resent: boolean }, RoomNotFound | E>;
  try {
    outcome = await deps.db.transaction(async (tx) => {
      await before?.(tx);
      return appendEventIn(tx, deps, auth, input, {
        onLocked: () => {
          lockWaitMs = performance.now() - startedAt;
        },
        change,
      });
    });
  } catch (error) {
    deps.logger.error("room event append failed", { ...ids, ...errorFields(error) });
    throw error;
  }
  if (!outcome.ok) return outcome;
  // The sources of the latency and lock wait metrics, of the counter of events by type and of the counter of
  // resends absorbed by the idempotency.
  deps.logger.info(outcome.value.resent ? "room event resend absorbed" : "room event appended", {
    ...ids,
    seq: outcome.value.event.seq,
    durationMs: Math.round(performance.now() - startedAt),
    lockWaitMs: Math.round(lockWaitMs),
  });
  if (!outcome.value.resent) await announceRoomEvent(deps, { roomId: input.roomId, seq: outcome.value.event.seq });
  return outcome;
}

/**
 * The same write inside the caller's transaction, for a use case whose change and events commit together. The
 * Room stays locked until that transaction ends; the caller announces each new event after the commit.
 */
export async function appendEventIn<E extends { code: string } = never>(
  tx: Tx,
  deps: Pick<Deps, "clock">,
  auth: AuthContext,
  input: NewRoomEvent,
  options: { onLocked?: () => void; change?: ((tx: Tx) => Promise<Result<void, E>>) | undefined } = {},
): Promise<Result<{ event: RoomEvent; resent: boolean }, RoomNotFound | E>> {
  const locked = await lockRoom(tx, auth, input.roomId);
  options.onLocked?.();
  if (!locked) return err({ code: "room_not_found" });
  const existing = await findEventByEventId(tx, auth, input.roomId, input.eventId);
  if (existing) return ok({ event: existing, resent: true });
  if (options.change) {
    const changed = await options.change(tx);
    if (!changed.ok) return changed;
  }
  const seq = await incrementLastSeq(tx, auth, input.roomId);
  const now = deps.clock.now();
  const event = await insertEvent(tx, auth, { ...input, id: uuidv7(now), seq, createdAt: now });
  return ok({ event, resent: false });
}
