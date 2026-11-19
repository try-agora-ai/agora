import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { findActiveRole } from "../identity/index.ts";
import { canArchiveRoom, canChangeRoom, canRestoreRoom } from "../policy/index.ts";
import { appendEventIn, type EventIdConflict } from "./append-event.ts";
import { type RoomNotFound, requireRoomAccess } from "./require-room-access.ts";
import { announceRoomEvent } from "./room-channel.ts";
import type { ArchiveCancelled, RoomEvent } from "./room-event.ts";
import { setRoomArchived } from "./rooms.repo.ts";

type ArchiveRoomError =
  | RoomNotFound
  | EventIdConflict
  | { code: "not_room_admin" }
  | { code: "default_room_not_archivable" }
  | { code: "room_archived" };

type RestoreRoomError = RoomNotFound | EventIdConflict | { code: "not_room_admin" } | { code: "room_not_archived" };

type Outcome = { event: RoomEvent; resent: boolean };
type ArchiveDeps = Pick<Deps, "db" | "redis" | "clock" | "logger">;

/** The facts of archiving and restoring, read under the Room's lock: the role always, an Owner may be a member. */
async function archiveFacts(tx: Tx, deps: ArchiveDeps, auth: AuthContext, roomId: string) {
  const access = await requireRoomAccess({ db: tx, logger: deps.logger }, auth, roomId);
  if (!access.ok) return access;
  // ADR-0135: a direct message is never archived, and answers as no Room would.
  if (!canChangeRoom(auth, access.value)) return err({ code: "room_not_found" } as const);
  const workspaceRole = access.value.workspaceRole ?? (await findActiveRole(tx, auth, auth.userId));
  return ok({ ...access.value, workspaceRole });
}

/**
 * #439 (decision 4 of epic #437): an active admin of the Room, or an Owner of the workspace from All rooms, archives
 * it. The Room and `room.archived` change in one transaction, under the Room's lock, decided by the `authorize` step
 * of every writer, so a resend is answered as the first was. The default Room is never archived. Nothing is deleted
 * (ADR-0029): archived, the Room only refuses writing (`room_archived`) and leaves its members' list.
 */
export async function archiveRoom(
  deps: ArchiveDeps,
  auth: AuthContext,
  input: { roomId: string; eventId: string },
  /**
   * #440: what the archive cancels, in its transaction under the Room's lock, after the Room took its archived state;
   * how many runs and approvals, for the line of the archive. The `runs` module passes it: it owns the runs.
   */
  cancel?: (tx: Tx, now: Date) => Promise<ArchiveCancelled>,
): Promise<Result<Outcome, ArchiveRoomError>> {
  const now = deps.clock.now();
  const payload: { cancelled?: ArchiveCancelled } = {};
  const outcome = await deps.db.transaction((tx) =>
    appendEventIn<ArchiveRoomError>(
      tx,
      deps,
      auth,
      {
        roomId: input.roomId,
        eventId: input.eventId,
        type: "room.archived",
        author: { type: "user", id: auth.userId },
        // Filled in `change`, under the Room's lock, before the event is written.
        payload,
      },
      {
        authorize: async (tx) => {
          const facts = await archiveFacts(tx, deps, auth, input.roomId);
          if (!facts.ok) return facts;
          if (canArchiveRoom(auth, facts.value)) return ok(undefined);
          return err({ code: facts.value.isDefault ? "default_room_not_archivable" : "not_room_admin" });
        },
        change: async (tx) => {
          if (!(await setRoomArchived(tx, auth, input.roomId, now))) return err({ code: "room_archived" });
          if (cancel) payload.cancelled = await cancel(tx, now);
          return ok(undefined);
        },
      },
    ),
  );
  return finish(deps, auth, input.roomId, outcome, "archived");
}

/** #439: only an active admin of the Room restores it; it takes writing again and returns to its members' list. */
export async function restoreRoom(
  deps: ArchiveDeps,
  auth: AuthContext,
  input: { roomId: string; eventId: string },
): Promise<Result<Outcome, RestoreRoomError>> {
  const outcome = await deps.db.transaction((tx) =>
    appendEventIn<RestoreRoomError>(
      tx,
      deps,
      auth,
      {
        roomId: input.roomId,
        eventId: input.eventId,
        type: "room.restored",
        author: { type: "user", id: auth.userId },
        payload: {},
      },
      {
        authorize: async (tx) => {
          const facts = await archiveFacts(tx, deps, auth, input.roomId);
          if (!facts.ok) return facts;
          return canRestoreRoom(auth, facts.value) ? ok(undefined) : err({ code: "not_room_admin" });
        },
        change: async (tx) =>
          (await setRoomArchived(tx, auth, input.roomId, null)) ? ok(undefined) : err({ code: "room_not_archived" }),
      },
    ),
  );
  return finish(deps, auth, input.roomId, outcome, "restored");
}

async function finish<E extends { code: string }>(
  deps: ArchiveDeps,
  auth: AuthContext,
  roomId: string,
  outcome: Result<Outcome, E>,
  change: "archived" | "restored",
): Promise<Result<Outcome, E>> {
  // ADR-0005: announced once the transaction has committed, never inside it.
  if (outcome.ok && !outcome.value.resent) await announceRoomEvent(deps, { roomId, seq: outcome.value.event.seq });
  // ADR-0014: ids only.
  const fields = { roomId: toPublicId("room", roomId), actorId: toPublicId("user", auth.userId) };
  if (outcome.ok) deps.logger.info(`room ${change}`, { ...fields, seq: outcome.value.event.seq });
  else
    deps.logger.info(`room ${change === "archived" ? "archive" : "restore"} refused`, {
      ...fields,
      reason: outcome.error.code,
    });
  return outcome;
}
