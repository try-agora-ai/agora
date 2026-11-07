import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { ok } from "../../platform/result.ts";
import { findActiveRole, findOldestOwnerOtherThan, findPeopleNames } from "../identity/index.ts";
import { canJoin } from "../policy/index.ts";
import { appendEventIn } from "./append-event.ts";
import type { RoomNotice } from "./room-channel.ts";
import type { MemberChangeType } from "./room-event.ts";
import {
  countAdmins,
  findMembership,
  findOldestMember,
  insertMember,
  listRoomIdsOfPerson,
  lockRoom,
  markMemberRemoved,
  updateMemberRole,
} from "./rooms.repo.ts";

/**
 * An Owner or a Manager takes a person out of the workspace (#10, ADR-0107): first the person leaves each of their
 * Rooms, with `member.removed`. A Room never stays without an admin (glossary): when they were its only admin, the
 * oldest member left becomes admin, with `member.promoted`; a Room left with nobody goes to the Owner removing them,
 * or, when an Owner removes themselves or a Manager removes someone, to the oldest Owner who stays, with
 * `member.added` and `member.promoted`.
 * Runs in the caller's transaction, which already holds the workspace row (ADR-0026): no other removal can hand
 * the person a Room after the list below is read. The removal and its events commit together, and the Rooms are
 * locked in id order. Returns what to announce after the commit.
 */
export async function leaveRoomsOfWorkspace(
  tx: Tx,
  deps: Pick<Deps, "clock">,
  auth: AuthContext,
  userId: string,
): Promise<RoomNotice[]> {
  const notices: RoomNotice[] = [];
  // ADR-0107: only an Owner keeps a Room left with nobody; a Manager does not read Rooms. Read under the workspace
  // lock the caller's transaction holds, so it is the role that decided the removal.
  const callerKeeps = auth.userId !== userId && (await findActiveRole(tx, auth, auth.userId)) === "owner";
  const record = async (roomId: string, type: MemberChangeType, subject: string) => {
    const name = (await findPeopleNames(tx, auth, [subject])).get(subject) ?? "";
    const appended = await appendEventIn(
      tx,
      deps,
      auth,
      {
        roomId,
        eventId: uuidv7(deps.clock.now()),
        type,
        author: { type: "user", id: auth.userId },
        payload: { userId: subject, name },
      },
      // removeMember already decided, under the workspace's lock, that the caller may take the person out; the
      // eventId is new, so there is no stored event to give back.
      { authorize: async () => ok(undefined) },
    );
    if (!appended.ok) throw new Error("a Room locked by this transaction is gone");
    notices.push({ roomId, seq: appended.value.event.seq });
  };

  for (const roomId of await listRoomIdsOfPerson(tx, auth, userId)) {
    await lockRoom(tx, auth, roomId);
    // A suspended member leaves too (#303): only a removed row ends a participation.
    const leaving = await findMembership(tx, auth, roomId, userId);
    if (!leaving) continue;
    await record(roomId, "member.removed", userId);
    await markMemberRemoved(tx, auth, roomId, userId, deps.clock.now());
    if (leaving.role !== "admin" || (await countAdmins(tx, auth, roomId)) > 0) continue;

    const oldest = await findOldestMember(tx, auth, roomId);
    if (oldest) {
      await updateMemberRole(tx, auth, roomId, oldest, "admin");
      await record(roomId, "member.promoted", oldest);
      continue;
    }
    // An Owner removing themselves, or a Manager, hands the Room to the oldest Owner who stays (#10). With no Owner
    // the database refuses the removal (ADR-0026) and this transaction rolls back.
    const heir = callerKeeps ? auth.userId : await findOldestOwnerOtherThan(tx, auth, userId);
    if (!heir) continue;
    // Every entry goes through canJoin (#14). An active Owner of the workspace always may enter a Room left with
    // nobody: they read every Collection by role, so the Room's entry requirement cannot refuse them and is not read
    // (ADR-0053). A later entry rule that refuses them must decide who keeps the Room, so it fails loudly here.
    const entry = canJoin(
      {
        workspaceId: auth.workspaceId,
        membership: await findMembership(tx, auth, roomId, heir),
        access: { role: "owner", grantedCollectionIds: [] },
      },
      { workspaceId: auth.workspaceId, entryRequirement: [] },
    );
    if (!entry.allowed) throw new Error(`the Owner who keeps a Room left with nobody cannot enter it: ${entry.reason}`);
    const now = deps.clock.now();
    await insertMember(tx, auth, {
      id: uuidv7(now),
      roomId,
      userId: heir,
      role: "admin",
      status: "active",
      createdAt: now,
    });
    // The log says the Owner came in before saying they became admin (#10).
    await record(roomId, "member.added", heir);
    await record(roomId, "member.promoted", heir);
  }
  return notices;
}
