import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { err, ok } from "../../platform/result.ts";
import { appendEventIn } from "./append-event.ts";
import { announceRoomEvent, type RoomNotice } from "./room-channel.ts";
import type { MemberAccessChangeType, RoomEventAuthor } from "./room-event.ts";
import { markMemberReinstated, markMemberSuspended } from "./rooms.repo.ts";

/**
 * #304: a member suspended in a Room, or back in it: who, their name now, and the Collections of the event (those they
 * lack, or those whose grant brought them back), with their names now. The author is who changed the access, or the
 * system for the reconciliation.
 */
export type MemberAccessChange = {
  roomId: string;
  userId: string;
  name: string;
  collections: Array<{ collectionId: string; name: string }>;
  author: RoomEventAuthor;
};

/**
 * Suspends the member in the Room, or brings them back, with `member.suspended` or `member.reinstated`, inside the
 * caller's transaction, which already holds the Room's lock (ADR-0026, order of locks). Nothing is written when the
 * person is not active (a suspension) or not suspended (a return): the notice of the new event, or `null`. The caller
 * announces it after the commit, with `announceMemberAccessChanges`.
 */
export async function changeMemberAccessIn(
  tx: Tx,
  deps: Pick<Deps, "clock">,
  auth: AuthContext,
  type: MemberAccessChangeType,
  change: MemberAccessChange,
): Promise<RoomNotice | null> {
  const appended = await appendEventIn<{ code: "unchanged" }>(
    tx,
    deps,
    auth,
    {
      roomId: change.roomId,
      eventId: uuidv7(deps.clock.now()),
      type,
      author: change.author,
      payload: { userId: change.userId, name: change.name, collections: change.collections },
    },
    {
      // The caller decided, under the locks, from the person's grants and the Room's entry requirement (#3, P1); the
      // eventId is new, so there is no stored event to give back.
      authorize: async () => ok(undefined),
      change: async () => {
        const changed =
          type === "member.suspended"
            ? await markMemberSuspended(tx, auth, change.roomId, change.userId, deps.clock.now())
            : await markMemberReinstated(tx, auth, change.roomId, change.userId);
        return changed ? ok(undefined) : err({ code: "unchanged" });
      },
    },
  );
  if (appended.ok) return { roomId: change.roomId, seq: appended.value.event.seq };
  if (appended.error.code === "unchanged") return null;
  throw new Error(`a Room locked by this transaction refused a member's access change: ${appended.error.code}`);
}

/**
 * After the commit: announces each new event on its Room's channel, where the follow of the suspended person reads
 * it and ends (#3, E5), and writes one log line for each, with ids only (ADR-0014). #1268: a suspended person is taken
 * out of the Room's ongoing call.
 */
export async function announceMemberAccessChanges(
  deps: Pick<Deps, "redis" | "logger" | "callExits">,
  auth: AuthContext,
  type: MemberAccessChangeType,
  changes: Array<{ notice: RoomNotice; userId: string; collectionIds: string[] }>,
): Promise<void> {
  for (const { notice, userId, collectionIds } of changes) {
    deps.logger.info(type === "member.suspended" ? "room member suspended" : "room member reinstated", {
      roomId: toPublicId("room", notice.roomId),
      userId: toPublicId("user", userId),
      collectionIds: collectionIds.map((id) => toPublicId("collection", id)),
      workspaceId: toPublicId("workspace", auth.workspaceId),
      seq: notice.seq,
    });
    await announceRoomEvent(deps, notice);
    if (type === "member.suspended") await deps.callExits?.(auth, { userId, roomIds: [notice.roomId] });
  }
}
