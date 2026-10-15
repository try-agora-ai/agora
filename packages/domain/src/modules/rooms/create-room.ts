import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { canJoin } from "../policy/index.ts";
import { insertMember, insertRoom, type RoomView } from "./rooms.repo.ts";

const MAX_NAME_LENGTH = 80;

type CreateRoomError = { code: "room_name_required" } | { code: "room_name_too_long" };

/**
 * Any person of the workspace creates a Room and becomes its admin. The Room and its admin are written in one
 * transaction: a Room never exists without an admin, and a member never without its Room.
 */
export async function createRoom(
  deps: Pick<Deps, "db" | "clock" | "logger">,
  auth: AuthContext,
  input: { name: string },
): Promise<Result<RoomView, CreateRoomError>> {
  const name = input.name.trim();
  if (name === "") return err({ code: "room_name_required" });
  if (name.length > MAX_NAME_LENGTH) return err({ code: "room_name_too_long" });

  // Every entry into a Room goes through canJoin (#14), the creator's too: a new Room has nothing yet that could
  // refuse them, but a rule added there later covers this path without anyone remembering it.
  const entry = canJoin({ workspaceId: auth.workspaceId, membership: null }, { workspaceId: auth.workspaceId });
  if (!entry.allowed) throw new Error(`The creator of a Room cannot join it: ${entry.reason}`);

  const now = deps.clock.now();
  const created = await deps.db.transaction(async (tx) => {
    const room = await insertRoom(tx, auth, { id: uuidv7(now), name, createdAt: now });
    await insertMember(tx, auth, {
      id: uuidv7(now),
      roomId: room.id,
      userId: auth.userId,
      role: "admin",
      status: "active",
      createdAt: now,
    });
    return room;
  });
  // The source of the "Rooms created" counter. The name is Room content and stays out (ADR-0014).
  deps.logger.info("room created", {
    roomId: toPublicId("room", created.id),
    workspaceId: toPublicId("workspace", auth.workspaceId),
    userId: toPublicId("user", auth.userId),
  });
  return ok(created);
}
