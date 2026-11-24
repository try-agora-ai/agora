import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok } from "../../platform/result.ts";
import { canChangeTurnTaking } from "../policy/index.ts";
import { requireRoomAccess } from "./require-room-access.ts";
import { lockRoom, setRoomTurnTaking, type TurnTaking } from "./rooms.repo.ts";

/**
 * #1328 (ADR-0117): an admin of the Room switches how its agents take a turn uncalled, in its chat and in its calls:
 * `natural` (they answer what is said to them or to the group) or `called_only` (only a mention or their name calls
 * them). Under the Room's lock, so an admin demoted meanwhile is refused.
 */
export async function changeRoomTurnTaking(
  deps: Pick<Deps, "db" | "logger">,
  auth: AuthContext,
  input: { roomId: string; turnTaking: TurnTaking },
) {
  return deps.db.transaction(async (tx) => {
    if (!(await lockRoom(tx, auth, input.roomId))) return err({ code: "room_not_found" } as const);
    const access = await requireRoomAccess({ db: tx, logger: deps.logger }, auth, input.roomId);
    if (!access.ok) return access;
    if (!canChangeTurnTaking(auth, access.value)) {
      if (access.value.kind !== "room") return err({ code: "room_not_found" } as const);
      return err(access.value.archived ? ({ code: "room_archived" } as const) : ({ code: "not_room_admin" } as const));
    }
    await setRoomTurnTaking(tx, auth, input.roomId, input.turnTaking);
    deps.logger.info("room turn-taking changed", {
      roomId: toPublicId("room", input.roomId),
      turnTaking: input.turnTaking,
    });
    return ok({ turnTaking: input.turnTaking });
  });
}
