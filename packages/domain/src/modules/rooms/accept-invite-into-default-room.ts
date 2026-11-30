import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { ok } from "../../platform/result.ts";
import { acceptInvite, findPeopleNames, type Viewer } from "../identity/index.ts";
import { canJoin } from "../policy/index.ts";
import { appendEventIn } from "./append-event.ts";
import { restoreConversationsIn } from "./conversations.ts";
import type { EntryAccess } from "./entry-access.ts";
import { announceMemberAccessChanges, changeMemberAccessIn } from "./member-access.ts";
import { announceRoomEvent, type RoomNotice } from "./room-channel.ts";
import { findMembership, insertMember, lockDefaultRoom } from "./rooms.repo.ts";

/** What the entry into the default Room wrote, to announce after the commit. */
export type Entered = {
  added: RoomNotice;
  suspended: { notice: RoomNotice; auth: AuthContext; collectionIds: string[] } | null;
};

/**
 * Runs in the transaction of the acceptance, which already holds the workspace row `FOR SHARE` (ADR-0026): locks
 * the default Room, has the person `join` the workspace, then writes their membership and `member.added`, which
 * they author. #303 (P7): a person who lacks a Collection of the Room's entry requirement is then suspended in it, in
 * the same transaction and by the suspension of #304 (ADR-0054), and the acceptance goes on. `undefined` when `join`
 * changed nothing (the person was already in) or the workspace predates default Rooms. #1413: joining at sign-up, by
 * a member's invite or a verified domain, enters the same way.
 */
export async function enterDefaultRoom(
  tx: Tx,
  deps: Pick<Deps, "clock">,
  auth: AuthContext,
  join: () => Promise<boolean>,
  entry: EntryAccess,
): Promise<Entered | undefined> {
  const roomId = await lockDefaultRoom(tx, auth);
  // The person's workspace row comes before their Room membership, which points to it with a foreign key. The row is
  // new, or one kept removed that no other operation touches, so writing it under the Room's lock closes no cycle.
  if (!(await join())) return undefined;
  await restoreConversationsIn(tx, deps, auth);
  if (roomId === undefined) return undefined;
  // Every entry into a Room goes through canJoin (#14). A person just in the workspace has no participation in it.
  const facts = await entry.hold(tx, auth, { roomId, userId: auth.userId });
  const decision = canJoin(
    {
      workspaceId: auth.workspaceId,
      membership: await findMembership(tx, auth, roomId, auth.userId),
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
  const added = { roomId, seq: appended.value.event.seq };
  if (decision.allowed) return { added, suspended: null };
  // ADR-0054: only changeMemberAccessIn suspends; the row was written active just above, under the same lock.
  const notice = await changeMemberAccessIn(tx, deps, auth, "member.suspended", {
    roomId,
    userId: auth.userId,
    name,
    collections: await entry.name(tx, auth, decision.collectionIds),
    author: { type: "user", id: auth.userId },
  });
  if (!notice) throw new Error("the member just added to the default Room is not active");
  return { added, suspended: { notice, auth, collectionIds: decision.collectionIds } };
}

/**
 * "Join workspace" (#10, #115): the invited person joins the workspace and, in the same transaction, its default
 * Room as a member, or suspended when they lack a Collection of it (#303). The Room's event is announced after the
 * commit (ADR-0005). `name`: the person's name, when their account has none (#1080).
 */
export async function acceptInviteIntoDefaultRoom(
  deps: Pick<Deps, "db" | "redis" | "logger" | "clock">,
  viewer: Viewer,
  token: string,
  entry: EntryAccess,
  name?: string,
) {
  const accepted = await acceptInvite(deps, viewer, { token, name }, (tx, auth, join) =>
    enterDefaultRoom(tx, deps, auth, join, entry),
  );
  if (!accepted.ok) return accepted;
  await announceEntered(deps, accepted.value.entered);
  return ok(accepted.value.workspace);
}

/** The Room events of an entry into the default Room, announced after its commit (ADR-0005). */
export async function announceEntered(
  deps: Pick<Deps, "db" | "redis" | "logger" | "clock">,
  entered: Entered | undefined,
): Promise<void> {
  if (!entered) return;
  await announceRoomEvent(deps, entered.added);
  if (entered.suspended) {
    const { notice, auth, collectionIds } = entered.suspended;
    await announceMemberAccessChanges(deps, auth, "member.suspended", [{ notice, userId: auth.userId, collectionIds }]);
  }
}
