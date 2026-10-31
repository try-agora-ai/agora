import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { ok, type Result } from "../../platform/result.ts";
import { findAgentSummaries } from "../agents/index.ts";
import { findPeopleNames } from "../identity/index.ts";
import { canManageMembers, canManageRoomAgents, canManageRoomCollections, canRenameRoom } from "../policy/index.ts";
import { openRoomForReading } from "./owner-opening.ts";
import type { RoomNotFound } from "./require-room-access.ts";
import { listLiveMembers, listRoomAgentIds, type RoomRole, type RoomView } from "./rooms.repo.ts";

export type RoomDetail = RoomView & {
  /** Who is in the Room, active or suspended (#304, #310), the oldest first. */
  members: Array<{ userId: string; name: string; role: RoomRole; status: "active" | "suspended" }>;
  /** The agents in the Room, with their current name; an archived one stays (#17). */
  agents: Array<{ agentId: string; name: string; archived: boolean }>;
  /** #365: the Room's last seq, read with the person's membership; what they write in this opening is sent with it. */
  lastSeq: number;
  /** #420: what the person may change in the Room, decided by the `policy` module on the membership read with it. */
  canRename: boolean;
  canManageMembers: boolean;
  canManageAgents: boolean;
  canManageCollections: boolean;
};

export async function getRoom(
  deps: Pick<Deps, "db" | "clock" | "logger" | "ownerOpeningWindowMs">,
  auth: AuthContext,
  roomId: string,
): Promise<Result<RoomDetail, RoomNotFound>> {
  const access = await openRoomForReading(deps, auth, roomId);
  if (!access.ok) return access;
  const members = await listLiveMembers(deps.db, auth, roomId);
  const names = await findPeopleNames(
    deps.db,
    auth,
    members.map((member) => member.userId),
  );
  const agentIds = await listRoomAgentIds(deps.db, auth, roomId);
  const agents = await findAgentSummaries(deps.db, auth, agentIds);
  return ok({
    ...access.value.room,
    lastSeq: access.value.lastSeq,
    canRename: canRenameRoom(auth, access.value),
    canManageMembers: canManageMembers(auth, access.value),
    canManageAgents: canManageRoomAgents(auth, access.value),
    canManageCollections: canManageRoomCollections(access.value),
    agents: agentIds.map((agentId) => {
      const agent = agents.get(agentId);
      // room_agent points to agent with a foreign key in the same workspace, and agents are never deleted.
      if (!agent) throw new Error("An agent of the Room is not an agent of the Room's workspace");
      return { agentId, ...agent };
    }),
    members: members.map((member) => {
      const name = names.get(member.userId);
      // room_member points to workspace_member with a foreign key: every member is a person of the workspace.
      if (name === undefined) throw new Error("A Room member is not a person of the Room's workspace");
      return { ...member, name };
    }),
  });
}
