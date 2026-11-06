import type { Deps } from "../../deps.ts";
import type { AuthContext, WorkspaceRole } from "../../platform/auth-context.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { err, ok } from "../../platform/result.ts";
import { holdActiveRole } from "../identity/index.ts";
import { canLinkCollection } from "../policy/index.ts";
import { appendEvent, incrementPermissionsVersion, requireRoomAccess } from "../rooms/index.ts";
import { hasActiveGrant } from "./grants.repo.ts";
import { holdCollectionRecord } from "./library.repo.ts";
import {
  logRoomCollectionChange,
  type RoomCollectionRefusal,
  type RoomCollectionResult,
} from "./room-collection-change.ts";
import { insertRoomCollection, isCollectionLinked } from "./room-collections.repo.ts";
import { holdMembersAccess } from "./room-permissions.ts";

type LinkCollectionError = Extract<
  RoomCollectionRefusal,
  {
    code:
      | "room_not_found"
      | "not_room_admin"
      | "collection_not_found"
      | "collection_already_in_room"
      | "members_without_access"
      | "room_archived"
      | "event_id_conflict";
  }
>;

/**
 * An admin of the Room, who sees the Collection, links it to the Room (#248): from then on it feeds the agent's search
 * there. The link and the `collection.added` event are written in one transaction. The locks follow ADR-0026: the
 * workspace row in share mode first, for the role as it is now, then the Room's, then the Collection's in share mode,
 * so a removal of the Collection either finishes before, and the link is refused, or waits and counts this Room.
 * #301 (ADR-0053): the link widens the Room's permissions, so every active member must read the Collection, and
 * each link adds one to the Room's version of them, carried by the event.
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
  // Filled under the Collection's lock: the event records the name it has when the link is written, not the one a
  // rename that finished while this waited replaced.
  const payload = { collectionId: input.collectionId, name: "", permissionsVersion: 0 };
  let role: WorkspaceRole | null = null;

  const outcome = await appendEvent<LinkCollectionError>(
    deps,
    auth,
    {
      roomId: input.roomId,
      eventId: input.eventId,
      type: "collection.added",
      author: { type: "user", id: auth.userId },
      payload,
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
        // #439: an archived Room takes no Collection; who may not manage them is told so first, below.
        const archived = room.value.archived;
        const collection = await holdCollectionRecord(tx, auth, input.collectionId);
        // An Owner sees every Collection: the grant is read only for a member.
        const granted = role === "owner" ? false : await hasActiveGrant(tx, auth, input.collectionId, auth.userId);
        // #301: after the Collection's lock, which a revoke of a grant to it takes first.
        const activeMembers = collection ? await holdMembersAccess(tx, auth, input.roomId, input.collectionId) : [];
        const decision = canLinkCollection(
          { role, membership: room.value.membership },
          collection ? { id: input.collectionId, hasActiveGrant: granted, audience: collection.audience } : null,
          { activeMembers },
        );
        // Who may not link it is told so first; #439, then the archived Room, before what its members lack, which is
        // the Room's state and not the person's permission.
        if (!decision.allowed && decision.reason !== "members_without_access") return err({ code: decision.reason });
        if (archived) return err({ code: "room_archived" });
        if (!decision.allowed) return err({ code: decision.reason, userIds: decision.userIds });
        if (!collection) return err({ code: "collection_not_found" });
        payload.name = collection.name;
        return ok(undefined);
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
        // #301: the link widens the Room's permissions, in the same transaction as its event.
        payload.permissionsVersion = await incrementPermissionsVersion(tx, auth, input.roomId);
        return ok(undefined);
      },
    },
  );
  logRoomCollectionChange(deps, auth, change, outcome);
  return outcome;
}
