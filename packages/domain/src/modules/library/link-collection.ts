import type { Deps } from "../../deps.ts";
import type { AuthContext, WorkspaceRole } from "../../platform/auth-context.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { err, ok } from "../../platform/result.ts";
import { holdActiveRole } from "../identity/index.ts";
import { canLinkCollection } from "../policy/index.ts";
import { appendEvent, requireRoomAccess } from "../rooms/index.ts";
import { hasActiveGrant } from "./grants.repo.ts";
import { findCollectionRecord, holdCollectionRecord } from "./library.repo.ts";
import {
  logRoomCollectionChange,
  type RoomCollectionRefusal,
  type RoomCollectionResult,
} from "./room-collection-change.ts";
import { insertRoomCollection, isCollectionLinked } from "./room-collections.repo.ts";

type LinkCollectionError = Extract<
  RoomCollectionRefusal,
  {
    code:
      | "room_not_found"
      | "not_room_admin"
      | "collection_not_found"
      | "collection_already_in_room"
      | "event_id_conflict";
  }
>;

/**
 * An admin of the Room, who sees the Collection, links it to the Room (#248): from then on it feeds the agent's search
 * there. The link and the `collection.added` event are written in one transaction. The locks follow ADR-0026: the
 * workspace row in share mode first, for the role as it is now, then the Room's, then the Collection's in share mode,
 * so a removal of the Collection either finishes before, and the link is refused, or waits and counts this Room.
 */
export async function linkCollection(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger">,
  auth: AuthContext,
  input: { roomId: string; eventId: string; collectionId: string },
): Promise<RoomCollectionResult<LinkCollectionError>> {
  const change = { roomId: input.roomId, collectionId: input.collectionId, type: "collection.added" as const };
  // A person outside the Room learns nothing about it, not even that it exists.
  const access = await requireRoomAccess(deps, auth, input.roomId);
  if (!access.ok) return access;
  // For the event's name, written only when the link is allowed; whether it is, is read again under the locks.
  const name = (await findCollectionRecord(deps.db, auth, input.collectionId))?.name ?? "";
  let role: WorkspaceRole | null = null;

  const outcome = await appendEvent<LinkCollectionError>(
    deps,
    auth,
    {
      roomId: input.roomId,
      eventId: input.eventId,
      type: "collection.added",
      author: { type: "user", id: auth.userId },
      payload: { collectionId: input.collectionId, name },
    },
    {
      before: async (tx) => {
        role = await holdActiveRole(tx, auth, auth.userId);
      },
      // ADR-0030: under the locks and before a resend is answered, so a resend reaches only who may still link it.
      authorize: async (tx) => {
        const room = await requireRoomAccess({ db: tx, logger: deps.logger }, auth, input.roomId);
        if (!room.ok) return room;
        if (role === null) return err({ code: "room_not_found" });
        const collection = await holdCollectionRecord(tx, auth, input.collectionId);
        // An Owner sees every Collection: the grant is read only for a member.
        const granted = role === "owner" ? false : await hasActiveGrant(tx, auth, input.collectionId, auth.userId);
        const decision = canLinkCollection({ role, membership: room.value.membership }, { hasActiveGrant: granted });
        if (!decision.allowed) return err({ code: decision.reason });
        return collection ? ok(undefined) : err({ code: "collection_not_found" });
      },
      change: async (tx) => {
        if (await isCollectionLinked(tx, auth, input.roomId, input.collectionId)) {
          return err({ code: "collection_already_in_room" });
        }
        const now = deps.clock.now();
        await insertRoomCollection(tx, auth, {
          id: uuidv7(now),
          roomId: input.roomId,
          collectionId: input.collectionId,
          now,
        });
        return ok(undefined);
      },
    },
  );
  logRoomCollectionChange(deps, auth, change, outcome);
  return outcome;
}
