import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { findPeopleNames } from "../identity/index.ts";
import { canSeeAllRooms } from "../policy/index.ts";
import { listMembersOfWorkspaceRooms, listRoomsOfWorkspace, type RoomView } from "./rooms.repo.ts";

export type RoomOfWorkspace = RoomView & {
  /** #439: archived, read-only and out of its members' lists. */
  archived: boolean;
  /** #711: the workspace's default Room, which is never archived. */
  isDefault: boolean;
  admins: Array<{ userId: string; name: string }>;
  memberCount: number;
  /** Whether the Owner looking is an active member of it. */
  isMember: boolean;
};

/**
 * "All rooms", in Manage (#21): every Room of the workspace, the most recent first, with its admins, how many members
 * it has and whether the Owner is one of them; #439, whether it is archived. Only an Owner sees it. Listing opens no Room, so nothing is recorded.
 */
export async function listAllRooms(
  deps: Pick<Deps, "db">,
  auth: AuthContext,
): Promise<Result<RoomOfWorkspace[], { code: "forbidden" }>> {
  if (!canSeeAllRooms(auth)) return err({ code: "forbidden" });
  const [rooms, members] = await Promise.all([
    listRoomsOfWorkspace(deps.db, auth),
    listMembersOfWorkspaceRooms(deps.db, auth),
  ]);
  const admins = members.filter((member) => member.role === "admin");
  const names = await findPeopleNames(deps.db, auth, [...new Set(admins.map((admin) => admin.userId))]);
  return ok(
    rooms.map((room) => {
      const inRoom = members.filter((member) => member.roomId === room.id);
      return {
        ...room,
        admins: inRoom
          .filter((member) => member.role === "admin")
          .map((admin) => {
            const name = names.get(admin.userId);
            // room_member points to workspace_member with a foreign key: every member is a person of the workspace.
            if (name === undefined) throw new Error("A Room admin is not a person of the Room's workspace");
            return { userId: admin.userId, name };
          }),
        memberCount: inRoom.length,
        isMember: inRoom.some((member) => member.userId === auth.userId),
      };
    }),
  );
}
