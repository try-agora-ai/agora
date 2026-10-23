import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { ok } from "../../platform/result.ts";
import { acceptInvite, findPeopleNames, type Viewer } from "../identity/index.ts";
import { canJoin } from "../policy/index.ts";
import { appendEventIn } from "./append-event.ts";
import type { EntryAccess } from "./entry-access.ts";
import { announceRoomEvent, type RoomNotice } from "./room-channel.ts";
import { findParticipation, insertMember, insertSuspendedMember, lockDefaultRoom } from "./rooms.repo.ts";

/**
 * Runs in the transaction of the acceptance, which already holds the workspace row `FOR SHARE` (ADR-0026): locks
 * the default Room, has the person `join` the workspace, then writes their membership and `member.added`, which
 * they author. #303 (P7): a person who lacks a Collection of the Room's entry requirement enters it suspended
 * instead, with `member.suspended`, and the acceptance goes on. Returns what to announce after the commit;
 * `undefined` when `join` changed nothing (the person was already in) or the workspace predates default Rooms.
 */
async function enterDefaultRoom(
  tx: Tx,
  deps: Pick<Deps, "clock">,
  auth: AuthContext,
  join: () => Promise<boolean>,
  entry: EntryAccess,
): Promise<RoomNotice | undefined> {
  const roomId = await lockDefaultRoom(tx, auth);
  // The person's workspace row comes before their Room membership, which points to it with a foreign key. The row is
  // new, or one kept removed that no other operation touches, so writing it under the Room's lock closes no cycle.
  if (!(await join()) || roomId === undefined) return undefined;
  // Every entry into a Room goes through canJoin (#14). A person just in the workspace has no participation in it.
  const facts = await entry.hold(tx, auth, { roomId, userId: auth.userId });
  const decision = canJoin(
    {
      workspaceId: auth.workspaceId,
      membership: await findParticipation(tx, auth, roomId, auth.userId),
      access: facts.person,
    },
    { workspaceId: auth.workspaceId, entryRequirement: facts.required },
  );
  // Only the Collections can refuse a person who just joined; a later entry rule that refuses them must decide what
  // the acceptance does, so it fails loudly here.
  if (!decision.allowed && decision.reason !== "missing_access") {
    throw new Error(`A person accepting an invite cannot join the default Room: ${decision.reason}`);
  }
  const now = deps.clock.now();
  const name = (await findPeopleNames(tx, auth, [auth.userId])).get(auth.userId) ?? "";
  // Entry was decided by canJoin above; the eventId is new, so there is no resend to answer (#162).
  const authorize = async () => ok(undefined);
  const appended = decision.allowed
    ? await appendEventIn(
        tx,
        deps,
        auth,
        {
          roomId,
          eventId: uuidv7(now),
          type: "member.added",
          author: { type: "user", id: auth.userId },
          payload: { userId: auth.userId, name },
        },
        {
          authorize,
          change: async (changing) => {
            await insertMember(changing, auth, {
              id: uuidv7(now),
              roomId,
              userId: auth.userId,
              role: "member",
              status: "active",
              createdAt: now,
            });
            return ok(undefined);
          },
        },
      )
    : await appendEventIn(
        tx,
        deps,
        auth,
        {
          roomId,
          eventId: uuidv7(now),
          type: "member.suspended",
          author: { type: "user", id: auth.userId },
          payload: { userId: auth.userId, name, collections: await entry.name(tx, auth, decision.collectionIds) },
        },
        {
          authorize,
          change: async (changing) => {
            await insertSuspendedMember(changing, auth, {
              id: uuidv7(now),
              roomId,
              userId: auth.userId,
              createdAt: now,
            });
            return ok(undefined);
          },
        },
      );
  if (!appended.ok) throw new Error("the default Room locked by this transaction is gone");
  return { roomId, seq: appended.value.event.seq };
}

/**
 * "Join workspace" (#10, #115): the invited person joins the workspace and, in the same transaction, its default
 * Room as a member, or suspended when they lack a Collection of it (#303). The Room's event is announced after the
 * commit (ADR-0005).
 */
export async function acceptInviteIntoDefaultRoom(
  deps: Pick<Deps, "db" | "redis" | "logger" | "clock">,
  viewer: Viewer,
  token: string,
  entry: EntryAccess,
) {
  const accepted = await acceptInvite(deps, viewer, token, (tx, auth, join) =>
    enterDefaultRoom(tx, deps, auth, join, entry),
  );
  if (!accepted.ok) return accepted;
  if (accepted.value.entered) await announceRoomEvent(deps, accepted.value.entered);
  return ok(accepted.value.workspace);
}
