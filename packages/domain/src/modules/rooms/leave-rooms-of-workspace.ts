import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { findPeopleNames } from "../identity/index.ts";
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
 * An Owner takes a person out of the workspace (#10): first the person leaves each of their Rooms, with
 * `member.removed`. A Room never stays without an admin (glossary): when they were its only admin, the oldest
 * member left becomes admin, or, in a Room left with nobody, the Owner removing them; with `member.promoted`.
 * Runs in the caller's transaction, so the removal and its events commit together; the Rooms are locked in id
 * order, before the workspace row, so two removals do not deadlock. Returns what to announce after the commit.
 */
export async function leaveRoomsOfWorkspace(
  tx: Tx,
  deps: Pick<Deps, "clock">,
  auth: AuthContext,
  userId: string,
): Promise<RoomNotice[]> {
  const notices: RoomNotice[] = [];
  const record = async (roomId: string, type: MemberChangeType, subject: string) => {
    const name = (await findPeopleNames(tx, auth, [subject])).get(subject) ?? "";
    const appended = await appendEventIn(tx, deps, auth, {
      roomId,
      eventId: uuidv7(deps.clock.now()),
      type,
      author: { type: "user", id: auth.userId },
      payload: { userId: subject, name },
    });
    if (!appended.ok) throw new Error("a Room locked by this transaction is gone");
    notices.push({ roomId, seq: appended.value.event.seq });
  };

  for (const roomId of await listRoomIdsOfPerson(tx, auth, userId)) {
    await lockRoom(tx, auth, roomId);
    const leaving = await findMembership(tx, auth, roomId, userId);
    if (!leaving) continue;
    await record(roomId, "member.removed", userId);
    await markMemberRemoved(tx, auth, roomId, userId, deps.clock.now());
    if (leaving.role !== "admin" || (await countAdmins(tx, auth, roomId)) > 0) continue;

    // An Owner leaving by themself has nobody to hand an empty Room to: it stays with nobody, pending a decision
    // on #10.
    const oldest = await findOldestMember(tx, auth, roomId);
    if (oldest) {
      await updateMemberRole(tx, auth, roomId, oldest, "admin");
      await record(roomId, "member.promoted", oldest);
    } else if (auth.userId !== userId) {
      const now = deps.clock.now();
      await insertMember(tx, auth, {
        id: uuidv7(now),
        roomId,
        userId: auth.userId,
        role: "admin",
        status: "active",
        createdAt: now,
      });
      // The log says the Owner came in before saying they became admin (#10).
      await record(roomId, "member.added", auth.userId);
      await record(roomId, "member.promoted", auth.userId);
    }
  }
  return notices;
}
