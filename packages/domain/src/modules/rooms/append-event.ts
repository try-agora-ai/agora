import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { WorkspaceScope } from "../../platform/auth-context.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { isNameBasedUuid, uuidv7 } from "../../platform/ids.ts";
import { errorFields } from "../../platform/logger.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import type { RoomNotFound } from "./require-room-access.ts";
import { announceRoomEvent } from "./room-channel.ts";
import type { NewRoomEvent, RoomEvent, RoomEventAuthor } from "./room-event.ts";
import { findEventByEventId, incrementLastSeq, insertEvent, lockRoom } from "./rooms.repo.ts";

/** The system writes as no one in particular: any two of its events have the same author. */
const sameAuthor = (a: RoomEventAuthor, b: RoomEventAuthor) =>
  a.type === "system" ? b.type === "system" : b.type !== "system" && a.type === b.type && a.id === b.id;

/** A resent `eventId` that names an event of another type or of another author: the event is not revealed (#162). */
export type EventIdConflict = { code: "event_id_conflict" };

type AppendSteps<E extends { code: string }> = {
  /** ADR-0072: monotonic epoch at the commit, before publication, for run-start timing only. */
  onCommitted?: ((at: number) => void) | undefined;
  /**
   * May the caller do this operation in this Room? Runs under the Room's lock, before the `eventId` is looked up,
   * so a resend only returns the stored event to someone who may still do the operation (#162). Required: every
   * writer decides it, even when the answer is always yes.
   */
  authorize: (tx: Tx) => Promise<Result<unknown, E>>;
  /**
   * Updates what the event records (the members of the Room), after the lock and before the seq is taken: it sees
   * the Room as no one else can change it, and a refusal it returns writes nothing. A resend returns the stored
   * event without running it again.
   */
  change?: ((tx: Tx) => Promise<Result<void, E>>) | undefined;
  /**
   * #383: writes what commits with the new event, after it is inserted, under the same lock: the runs a message asks
   * for. Not run for a resend.
   */
  after?: ((tx: Tx, event: RoomEvent) => Promise<void>) | undefined;
};

type AppendResult<E extends { code: string }> = Result<
  { event: RoomEvent; resent: boolean },
  RoomNotFound | EventIdConflict | E
>;

/**
 * The only writer of the log of the Room (ADR-0010). In one transaction: lock the Room row, increment its
 * `last_seq` and insert the event with the new value. Sending an `eventId` the Room already has returns the stored
 * event without consuming a seq (`resent: true`), when it has the same author and type; otherwise the send is an
 * `event_id_conflict`. A new event is announced on the Room's channel once the transaction has committed, never
 * inside it (ADR-0005).
 *
 * `input` is written as it is once `authorize` and `change` returned: a writer whose payload records a row it locks
 * in them, as the name of a Collection (#248), fills it there.
 *
 * `before`, when given, runs first in the same transaction, before the Room is locked: it takes the locks that
 * come before a Room's (ADR-0026, order of locks).
 */
export async function appendEvent<E extends { code: string } = never>(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger">,
  auth: WorkspaceScope,
  input: NewRoomEvent,
  steps: AppendSteps<E> & { before?: (tx: Tx) => Promise<void> },
): Promise<AppendResult<E>> {
  // ADR-0014: ids, type and timings only; the payload is Room content and stays out of the logs.
  const ids = { roomId: toPublicId("room", input.roomId), eventId: input.eventId, type: input.type };
  const startedAt = performance.now();
  let lockWaitMs = 0;
  let outcome: AppendResult<E>;
  try {
    outcome = await deps.db.transaction(async (tx) => {
      await steps.before?.(tx);
      return appendEventIn(tx, deps, auth, input, {
        ...steps,
        onLocked: () => {
          lockWaitMs = performance.now() - startedAt;
        },
      });
    });
  } catch (error) {
    deps.logger.error("room event append failed", { ...ids, ...errorFields(error) });
    throw error;
  }
  if (!outcome.ok) return outcome;
  if (!outcome.value.resent) steps.onCommitted?.(performance.timeOrigin + performance.now());
  const recordedIds = { ...ids, type: outcome.value.event.type };
  // The sources of the latency and lock wait metrics, of the counter of events by type and of the counter of
  // resends absorbed by the idempotency.
  deps.logger.info(outcome.value.resent ? "room event resend absorbed" : "room event appended", {
    ...recordedIds,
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
  auth: WorkspaceScope,
  input: NewRoomEvent,
  steps: AppendSteps<E> & { onLocked?: () => void },
): Promise<AppendResult<E>> {
  const locked = await lockRoom(tx, auth, input.roomId);
  steps.onLocked?.();
  if (!locked) return err({ code: "room_not_found" });
  const allowed = await steps.authorize(tx);
  if (!allowed.ok) return allowed;
  // ADR-0040: the system derives the event id of a run's states, retry and reply from the run (version 8), and a
  // person who took one first, with an event of their own, would block that step forever.
  if (input.author.type === "user" && isNameBasedUuid(input.eventId)) return err({ code: "event_id_conflict" });
  const existing = await findEventByEventId(tx, auth, input.roomId, input.eventId);
  if (existing) {
    // Someone else's event, or one of another operation, is not this request's to read (#162).
    const same = existing.type === input.type && sameAuthor(existing.author, input.author);
    return same ? ok({ event: existing, resent: true }) : err({ code: "event_id_conflict" });
  }
  if (steps.change) {
    const changed = await steps.change(tx);
    if (!changed.ok) return changed;
  }
  const seq = await incrementLastSeq(tx, auth, input.roomId);
  const now = deps.clock.now();
  const event = await insertEvent(tx, auth, { ...input, id: uuidv7(now), seq, createdAt: now });
  await steps.after?.(tx, event);
  return ok({ event, resent: false });
}
