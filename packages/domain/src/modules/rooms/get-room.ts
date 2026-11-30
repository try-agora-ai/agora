import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { ok, type Result } from "../../platform/result.ts";
import { findAgentSummaries } from "../agents/index.ts";
import { findActiveRole, findPeopleNames, findPhotoVersions } from "../identity/index.ts";
import {
  canArchiveRoom,
  canBringAgentToMeeting,
  canChangeRoomWelcome,
  canChangeTurnTaking,
  canConfirmMemory,
  canManageMembers,
  canManageRoomAgents,
  canRenameRoom,
  canRestoreRoom,
  canStartCall,
} from "../policy/index.ts";
import { openRoomForReading, type WithConversationTalk } from "./owner-opening.ts";
import type { RoomNotFound } from "./require-room-access.ts";
import {
  findRoomTurnFacts,
  findRoomWelcomeFacts,
  isRoomMemoryEnabled,
  listLiveMembers,
  listRoomAgentIds,
  type RoomRole,
  type RoomView,
  type TurnTaking,
} from "./rooms.repo.ts";

export type RoomDetail = RoomView & {
  /** Who is in the Room, active or suspended (#304, #310), the oldest first. */
  members: Array<{
    userId: string;
    name: string;
    /** ADR-0137: the version of the person's provider photo, `null` without one. */
    photoVersion: string | null;
    role: RoomRole;
    status: "active" | "suspended";
  }>;
  /** The agents in the Room, with their current name; an archived one stays (#17). */
  agents: Array<{ agentId: string; name: string; archived: boolean }>;
  /** #365: the Room's last seq, read with the person's membership; what they write in this opening is sent with it. */
  lastSeq: number;
  /** #420: what the person may change in the Room, decided by the `policy` module on the membership read with it. */
  canRename: boolean;
  canManageMembers: boolean;
  canManageAgents: boolean;
  /** #439: the Room is archived, read-only; who may archive it and who may restore it, by the `policy` module. */
  archived: boolean;
  canArchive: boolean;
  canRestore: boolean;
  /** #988 (ADR-0110): "Mark as decision" on a message, while the Room is not archived and its memory is on. */
  canMarkMemory: boolean;
  /** #1043: "Add agent to call": an admin of the Room, where a meeting bot is configured. */
  canStartCall: boolean;
  /** #1244 (ADR-0143): "Bring agent to meeting": an active member, where the meeting gateway is configured. */
  canBringAgentToMeeting: boolean;
  /** #1328: how the Room's agents take a turn uncalled, and whether the person switches it. */
  turnTaking: TurnTaking;
  canChangeTurnTaking: boolean;
  /** #1411 (ADR-0171): whether the team Room's lead welcomes new members, and whether the person switches it. */
  welcomeNewMembers: boolean;
  canChangeWelcome: boolean;
};

export async function getRoom(
  deps: Pick<Deps, "db" | "clock" | "logger" | "ownerOpeningWindowMs" | "callMedia" | "meetingGateway"> &
    WithConversationTalk,
  auth: AuthContext,
  roomId: string,
): Promise<Result<RoomDetail, RoomNotFound>> {
  const access = await openRoomForReading(deps, auth, roomId);
  if (!access.ok) return access;
  const members = await listLiveMembers(deps.db, auth, roomId);
  const memberIds = members.map((member) => member.userId);
  const names = await findPeopleNames(deps.db, auth, memberIds);
  const photos = await findPhotoVersions(deps.db, auth, memberIds);
  const agentIds = await listRoomAgentIds(deps.db, auth, roomId);
  const agents = await findAgentSummaries(deps.db, auth, agentIds);
  const { archived } = access.value;
  // #439: archiving reads the role always, an Owner may be a member; the reading reads it only for someone outside.
  const workspaceRole = access.value.workspaceRole ?? (await findActiveRole(deps.db, auth, auth.userId));
  const archiveFacts = { ...access.value, workspaceRole };
  const welcome = await findRoomWelcomeFacts(deps.db, auth, roomId);
  return ok({
    ...access.value.room,
    lastSeq: access.value.lastSeq,
    // An archived Room takes no change until it is restored, whoever asks.
    canRename: !archived && canRenameRoom(auth, access.value),
    canManageMembers: !archived && canManageMembers(auth, access.value),
    canManageAgents: !archived && canManageRoomAgents(auth, access.value),
    archived,
    canArchive: !archived && canArchiveRoom(auth, archiveFacts),
    canRestore: archived && canRestoreRoom(auth, archiveFacts),
    canMarkMemory: canConfirmMemory(auth, {
      ...access.value,
      memoryEnabled: await isRoomMemoryEnabled(deps.db, auth, roomId),
    }),
    canStartCall: canStartCall(auth, { ...access.value, callsConfigured: deps.callMedia !== undefined }),
    turnTaking: (await findRoomTurnFacts(deps.db, auth, roomId))?.turnTaking ?? "natural",
    canChangeTurnTaking: canChangeTurnTaking(auth, access.value),
    welcomeNewMembers: welcome?.welcomeNewMembers ?? true,
    canChangeWelcome: canChangeRoomWelcome(auth, {
      ...access.value,
      teamRoom: (welcome?.teamTemplate ?? null) !== null,
    }),
    canBringAgentToMeeting: canBringAgentToMeeting(auth, {
      ...access.value,
      callsConfigured: deps.callMedia !== undefined && deps.meetingGateway !== undefined,
    }),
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
      return { ...member, name, photoVersion: photos.get(member.userId) ?? null };
    }),
  });
}
