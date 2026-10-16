import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { ok, type Result } from "../../platform/result.ts";
import { findPeopleNames } from "../identity/index.ts";
import { openRoomForReading } from "./owner-opening.ts";
import type { RoomNotFound } from "./require-room-access.ts";
import { listMembers, type RoomRole, type RoomView } from "./rooms.repo.ts";

export type RoomDetail = RoomView & { members: Array<{ userId: string; name: string; role: RoomRole }> };

export async function getRoom(
  deps: Pick<Deps, "db" | "clock" | "logger" | "ownerOpeningWindowMs">,
  auth: AuthContext,
  roomId: string,
): Promise<Result<RoomDetail, RoomNotFound>> {
  const access = await openRoomForReading(deps, auth, roomId);
  if (!access.ok) return access;
  const members = await listMembers(deps.db, auth, roomId);
  const names = await findPeopleNames(
    deps.db,
    auth,
    members.map((member) => member.userId),
  );
  return ok({
    ...access.value.room,
    members: members.map((member) => {
      const name = names.get(member.userId);
      // room_member points to workspace_member with a foreign key: every member is a person of the workspace.
      if (name === undefined) throw new Error("A Room member is not a person of the Room's workspace");
      return { ...member, name };
    }),
  });
}
