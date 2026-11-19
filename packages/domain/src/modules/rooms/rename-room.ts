import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { canChangeRoom, canRenameRoom } from "../policy/index.ts";
import { appendEventIn, type EventIdConflict } from "./append-event.ts";
import { type RoomNotFound, requireRoomAccess } from "./require-room-access.ts";
import { announceRoomEvent } from "./room-channel.ts";
import type { RoomEvent } from "./room-event.ts";
import { checkRoomName } from "./room-name.ts";
import { updateRoomName } from "./rooms.repo.ts";

type RenameRoomError =
  | RoomNotFound
  | EventIdConflict
  | { code: "not_room_admin" }
  | { code: "room_name_required" }
  | { code: "room_name_too_long" }
  | { code: "room_name_unchanged" }
  | { code: "room_archived" };

type RenameOutcome = { event: RoomEvent; resent: boolean };

/**
 * An admin of the Room renames it (#115), the default Room included: the name changes and `room.renamed` enters the
 * log in one transaction, under the Room's lock, so every member reads the rename in the order of the Room. Who may
 * rename is decided under that lock too, by the `authorize` step of every writer, before a resend is answered (#162):
 * an admin demoted meanwhile, or a person who left the Room, is refused.
 */
export async function renameRoom(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger">,
  auth: AuthContext,
  input: { roomId: string; eventId: string; name: string },
): Promise<Result<RenameOutcome, RenameRoomError>> {
  const checked = checkRoomName(input.name);
  if (!checked.ok) return checked;
  const name = checked.value;

  const outcome = await deps.db.transaction((tx) =>
    appendEventIn<RenameRoomError>(
      tx,
      deps,
      auth,
      {
        roomId: input.roomId,
        eventId: input.eventId,
        type: "room.renamed",
        author: { type: "user", id: auth.userId },
        payload: { name },
      },
      {
        // Under the Room's lock: an admin removed or demoted while the rename waits for it is refused.
        authorize: async (tx) => {
          // A person outside the Room learns nothing about it, not even that it exists.
          const access = await requireRoomAccess({ db: tx, logger: deps.logger }, auth, input.roomId);
          if (!access.ok) return access;
          // ADR-0135: a direct message has no name of its own, and answers as no Room would.
          if (!canChangeRoom(auth, access.value)) return err({ code: "room_not_found" });
          if (!canRenameRoom(auth, access.value)) return err({ code: "not_room_admin" });
          // #439: an archived Room is read-only until an admin restores it.
          return access.value.archived ? err({ code: "room_archived" }) : ok(undefined);
        },
        change: async (tx) =>
          (await updateRoomName(tx, auth, input.roomId, name)) ? ok(undefined) : err({ code: "room_name_unchanged" }),
      },
    ),
  );
  // ADR-0005: announced once the transaction has committed, never inside it.
  if (outcome.ok && !outcome.value.resent) {
    await announceRoomEvent(deps, { roomId: input.roomId, seq: outcome.value.event.seq });
  }
  // ADR-0014: ids only; the name is Room content and stays out.
  const fields = { roomId: toPublicId("room", input.roomId), actorId: toPublicId("user", auth.userId) };
  if (outcome.ok) deps.logger.info("room renamed", { ...fields, seq: outcome.value.event.seq });
  else deps.logger.info("room rename refused", { ...fields, reason: outcome.error.code });
  return outcome;
}
