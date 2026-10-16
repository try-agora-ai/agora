import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { canRenameRoom } from "../policy/index.ts";
import { appendEventIn } from "./append-event.ts";
import type { RoomNotFound } from "./require-room-access.ts";
import { announceRoomEvent } from "./room-channel.ts";
import type { RoomEvent } from "./room-event.ts";
import { checkRoomName } from "./room-name.ts";
import { findMembership, lockRoom, updateRoomName } from "./rooms.repo.ts";

type RenameRoomError =
  | RoomNotFound
  | { code: "not_room_admin" }
  | { code: "room_name_required" }
  | { code: "room_name_too_long" }
  | { code: "room_name_unchanged" };

type RenameOutcome = { event: RoomEvent; resent: boolean };

/**
 * An admin of the Room renames it (#115), the default Room included: the name changes and `room.renamed` enters the
 * log in one transaction, under the Room's lock, so every member reads the rename in the order of the Room. Who may
 * rename is decided under that lock too, before a resend is answered: an admin demoted meanwhile, or a person who
 * left the Room, is refused.
 */
export async function renameRoom(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger">,
  auth: AuthContext,
  input: { roomId: string; eventId: string; name: string },
): Promise<Result<RenameOutcome, RenameRoomError>> {
  const checked = checkRoomName(input.name);
  if (!checked.ok) return checked;
  const name = checked.value;

  const outcome = await deps.db.transaction(async (tx): Promise<Result<RenameOutcome, RenameRoomError>> => {
    // Checked before `appendEventIn` looks up the eventId: a resend answers with the stored event, whatever it is,
    // and a person who may not rename must get the refusal, not that event (AGENTS.md: 404 for who cannot see).
    if (!(await lockRoom(tx, auth, input.roomId))) return err({ code: "room_not_found" });
    const membership = await findMembership(tx, auth, input.roomId, auth.userId);
    // A person outside the Room learns nothing about it, not even that it exists.
    if (!membership) return err({ code: "room_not_found" });
    if (!canRenameRoom(auth, { membership })) return err({ code: "not_room_admin" });
    return appendEventIn<RenameRoomError>(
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
        change: async (tx) =>
          (await updateRoomName(tx, auth, input.roomId, name)) ? ok(undefined) : err({ code: "room_name_unchanged" }),
      },
    );
  });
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
