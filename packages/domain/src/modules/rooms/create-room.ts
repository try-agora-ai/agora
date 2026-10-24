import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { holdActiveMembership } from "../identity/index.ts";
import { canJoin } from "../policy/index.ts";
import { checkRoomName } from "./room-name.ts";
import { insertMember, insertRoom, type RoomView } from "./rooms.repo.ts";

type CreateRoomError = { code: "room_name_required" } | { code: "room_name_too_long" } | { code: "not_in_workspace" };

/**
 * Any person of the workspace creates a Room and becomes its admin. The Room and its admin are written in one
 * transaction: a Room never exists without an admin, and a member never without its Room. That the creator is
 * still in the workspace is read in that transaction, holding the workspace row (ADR-0026, order of locks): a
 * person removed while the request ran gets `not_in_workspace`, and a removal waits for a creation in progress.
 */
export async function createRoom(
  deps: Pick<Deps, "db" | "clock" | "logger">,
  auth: AuthContext,
  input: { name: string },
): Promise<Result<RoomView, CreateRoomError>> {
  const checked = checkRoomName(input.name);
  if (!checked.ok) return checked;
  const name = checked.value;

  const now = deps.clock.now();
  const created = await deps.db.transaction(async (tx): Promise<Result<RoomView, CreateRoomError>> => {
    const inWorkspace = await holdActiveMembership(tx, auth, auth.userId);
    // Every entry into a Room goes through canJoin (#14), the creator's too: a new Room has nothing yet that could
    // refuse them, no Collection either, but a rule added there later covers this path without anyone remembering it.
    const entry = canJoin(
      {
        workspaceId: inWorkspace ? auth.workspaceId : null,
        membership: null,
        access: { role: inWorkspace ? auth.role : null, grantedCollectionIds: [] },
      },
      { workspaceId: auth.workspaceId, entryRequirement: [] },
    );
    if (!entry.allowed && entry.reason === "not_in_workspace") return err({ code: "not_in_workspace" });
    if (!entry.allowed) throw new Error(`The creator of a Room cannot join it: ${entry.reason}`);
    const room = await insertRoom(tx, auth, { id: uuidv7(now), name, createdAt: now });
    await insertMember(tx, auth, {
      id: uuidv7(now),
      roomId: room.id,
      userId: auth.userId,
      role: "admin",
      status: "active",
      createdAt: now,
    });
    return ok(room);
  });
  if (!created.ok) return created;
  // The source of the "Rooms created" counter. The name is Room content and stays out (ADR-0014).
  deps.logger.info("room created", {
    roomId: toPublicId("room", created.value.id),
    workspaceId: toPublicId("workspace", auth.workspaceId),
    userId: toPublicId("user", auth.userId),
  });
  return created;
}
