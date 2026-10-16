import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { ok } from "../../platform/result.ts";
import { acceptInvite, findPeopleNames, type Viewer } from "../identity/index.ts";
import { canJoin } from "../policy/index.ts";
import { appendEventIn } from "./append-event.ts";
import { announceRoomEvent, type RoomNotice } from "./room-channel.ts";
import { findMembership, insertMember, lockDefaultRoom } from "./rooms.repo.ts";

/**
 * Runs in the transaction of the acceptance, which already holds the workspace row `FOR SHARE` (ADR-0026): locks
 * the default Room, has the person `join` the workspace, then writes their membership and `member.added`, which
 * they author. Returns what to announce after the commit; `undefined` when `join` changed nothing (the person was
 * already in) or the workspace predates default Rooms.
 */
async function enterDefaultRoom(
  tx: Tx,
  deps: Pick<Deps, "clock">,
  auth: AuthContext,
  join: () => Promise<boolean>,
): Promise<RoomNotice | undefined> {
  const roomId = await lockDefaultRoom(tx, auth);
  // The person's workspace row comes before their Room membership, which points to it with a foreign key. The row is
  // new, or one kept removed that no other operation touches, so writing it under the Room's lock closes no cycle.
  if (!(await join()) || roomId === undefined) return undefined;
  // Every entry into a Room goes through canJoin (#14). A person just in the workspace has no active membership; a
  // later entry rule that refuses them must decide what the acceptance does, so it fails loudly here.
  const entry = canJoin(
    { workspaceId: auth.workspaceId, membership: await findMembership(tx, auth, roomId, auth.userId) },
    { workspaceId: auth.workspaceId },
  );
  if (!entry.allowed) throw new Error(`A person accepting an invite cannot join the default Room: ${entry.reason}`);
  const now = deps.clock.now();
  const name = (await findPeopleNames(tx, auth, [auth.userId])).get(auth.userId) ?? "";
  const appended = await appendEventIn(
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
      // Entry was decided by canJoin above; the eventId is new, so there is no resend to answer (#162).
      authorize: async () => ok(undefined),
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
  );
  if (!appended.ok) throw new Error("the default Room locked by this transaction is gone");
  return { roomId, seq: appended.value.event.seq };
}

/**
 * "Join workspace" (#10, #115): the invited person joins the workspace and, in the same transaction, its default
 * Room as a member. The Room's event is announced after the commit (ADR-0005).
 */
export async function acceptInviteIntoDefaultRoom(
  deps: Pick<Deps, "db" | "redis" | "logger" | "clock">,
  viewer: Viewer,
  token: string,
) {
  const accepted = await acceptInvite(deps, viewer, token, (tx, auth, join) => enterDefaultRoom(tx, deps, auth, join));
  if (!accepted.ok) return accepted;
  if (accepted.value.entered) await announceRoomEvent(deps, accepted.value.entered);
  return ok(accepted.value.workspace);
}
