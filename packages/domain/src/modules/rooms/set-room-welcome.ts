import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok } from "../../platform/result.ts";
import { canChangeRoomWelcome } from "../policy/index.ts";
import { requireRoomAccess } from "./require-room-access.ts";
import { findRoomWelcomeFacts, lockRoom, setRoomWelcome } from "./rooms.repo.ts";

/**
 * #1411 (ADR-0171): an admin of a team Room switches "Welcome new members": whether its lead agent greets each person
 * who enters it for the first time. Under the Room's lock, so an admin demoted meanwhile is refused, and a welcome
 * deciding under the same lock reads the switch before or after it.
 */
export async function changeRoomWelcome(
  deps: Pick<Deps, "db" | "logger">,
  auth: AuthContext,
  input: { roomId: string; welcomeNewMembers: boolean },
) {
  return deps.db.transaction(async (tx) => {
    if (!(await lockRoom(tx, auth, input.roomId))) return err({ code: "room_not_found" } as const);
    const access = await requireRoomAccess({ db: tx, logger: deps.logger }, auth, input.roomId);
    if (!access.ok) return access;
    const teamRoom = ((await findRoomWelcomeFacts(tx, auth, input.roomId))?.teamTemplate ?? null) !== null;
    if (!canChangeRoomWelcome(auth, { ...access.value, teamRoom })) {
      if (access.value.kind !== "room") return err({ code: "room_not_found" } as const);
      if (access.value.archived) return err({ code: "room_archived" } as const);
      return err(teamRoom ? ({ code: "not_room_admin" } as const) : ({ code: "not_a_team_room" } as const));
    }
    await setRoomWelcome(tx, auth, input.roomId, input.welcomeNewMembers);
    deps.logger.info("room welcome changed", {
      roomId: toPublicId("room", input.roomId),
      welcomeNewMembers: input.welcomeNewMembers,
    });
    return ok({ welcomeNewMembers: input.welcomeNewMembers });
  });
}
