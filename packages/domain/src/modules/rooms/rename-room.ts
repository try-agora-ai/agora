import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { canRenameRoom } from "../policy/index.ts";
import { appendEvent } from "./append-event.ts";
import type { RoomNotFound } from "./require-room-access.ts";
import type { RoomEvent } from "./room-event.ts";
import { checkRoomName } from "./room-name.ts";
import { findMembership, updateRoomName } from "./rooms.repo.ts";

type RenameRoomError =
  | RoomNotFound
  | { code: "not_room_admin" }
  | { code: "room_name_required" }
  | { code: "room_name_too_long" }
  | { code: "room_name_unchanged" };

/**
 * An admin of the Room renames it (#115), the default Room included: the name changes and `room.renamed` enters the
 * log in one transaction, under the Room's lock, so every member reads the rename in the order of the Room. Who may
 * rename is decided under that lock too: an admin demoted meanwhile is refused.
 */
export async function renameRoom(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger">,
  auth: AuthContext,
  input: { roomId: string; eventId: string; name: string },
): Promise<Result<{ event: RoomEvent; resent: boolean }, RenameRoomError>> {
  const checked = checkRoomName(input.name);
  if (!checked.ok) return checked;
  const name = checked.value;

  const outcome = await appendEvent<RenameRoomError>(
    deps,
    auth,
    {
      roomId: input.roomId,
      eventId: input.eventId,
      type: "room.renamed",
      author: { type: "user", id: auth.userId },
      payload: { name },
    },
    async (tx) => {
      const membership = await findMembership(tx, auth, input.roomId, auth.userId);
      // A person outside the Room learns nothing about it, not even that it exists.
      if (!membership) return err({ code: "room_not_found" });
      if (!canRenameRoom(auth, { membership })) return err({ code: "not_room_admin" });
      if (!(await updateRoomName(tx, auth, input.roomId, name))) return err({ code: "room_name_unchanged" });
      return ok(undefined);
    },
  );
  // ADR-0014: ids only; the name is Room content and stays out.
  const fields = { roomId: toPublicId("room", input.roomId), actorId: toPublicId("user", auth.userId) };
  if (outcome.ok) deps.logger.info("room renamed", { ...fields, seq: outcome.value.event.seq });
  else deps.logger.info("room rename refused", { ...fields, reason: outcome.error.code });
  return outcome;
}
