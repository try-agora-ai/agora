import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { listMemberRecords } from "../identity/index.ts";
import { canMaintainCollection } from "../policy/index.ts";
import { listActiveMemberIds, listRoomsSeenByCaller } from "../rooms/index.ts";
import { readersByAudience } from "./change-collection-audience.ts";
import { type ChangeRefusal, findVisibleCollection } from "./collection-access.ts";
import { listGrantRecords } from "./grants.repo.ts";
import { listAgentsKnowing } from "./library.repo.ts";
import { findRoomsRequiringCollection } from "./room-access.ts";

type Named = { id: string; name: string };

export type AudienceImpact = {
  /** Who reads it only while it is open, by name, with the Rooms requiring it where they are active. */
  people: Array<{ userId: string; name: string; rooms: Named[]; otherRooms: number }>;
  agents: Named[];
};

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);

/**
 * ADR-0104: what restricting the Collection takes, for its Owner or maintainer to confirm: each person who would stop
 * reading it and the Rooms they would be suspended in, named only when the caller is an active member there and
 * otherwise only counted (#17), personal conversations not even counted, and the agents that know it. Of a
 * restricted Collection, only the agents. Read without locks: the change checks again under them and refuses if
 * someone else would lose access.
 */
export async function previewCollectionAudience(
  deps: Pick<Deps, "db">,
  auth: AuthContext,
  collectionId: string,
): Promise<Result<AudienceImpact, ChangeRefusal | { code: "company_collection_fixed" }>> {
  return deps.db.transaction(async (tx) => {
    const visible = await findVisibleCollection(tx, auth, collectionId);
    if (!visible) return err({ code: "collection_not_found" as const });
    if (!canMaintainCollection({ role: visible.role }, { isMaintainer: visible.isMaintainer }))
      return err({ code: "forbidden" as const });
    // #946: the Company is never restricted, so there is no impact to show.
    if (visible.record.isCompany) return err({ code: "company_collection_fixed" as const });
    const agents = (await listAgentsKnowing(tx, auth, collectionId)).map(({ id, name }) => ({ id, name }));
    if (visible.record.audience !== "open") return ok({ people: [], agents });
    const granted = new Set((await listGrantRecords(tx, auth, collectionId)).map((grant) => grant.userId));
    const people = readersByAudience(await listMemberRecords(tx, auth), granted);
    // Shared Rooms only, as "Used by" counts them: a personal conversation, kept or deleted, is not counted, or the
    // number would tell how many conversations another person keeps (#17).
    const shared = await listRoomsSeenByCaller(tx, auth, await findRoomsRequiringCollection(tx, auth, collectionId));
    const named = new Map(shared.filter((room) => room.visible).map((room) => [room.id, room.name]));
    const roomsOf = new Map<string, string[]>();
    // `shared` comes ordered by name, so each person's Rooms keep that order.
    for (const { id: roomId } of shared) {
      for (const userId of await listActiveMemberIds(tx, auth, roomId))
        roomsOf.set(userId, [...(roomsOf.get(userId) ?? []), roomId]);
    }
    return ok({
      people: people
        .map(({ userId, name }) => {
          const roomIds = roomsOf.get(userId) ?? [];
          const rooms = roomIds.flatMap((id) => {
            const roomName = named.get(id);
            return roomName === undefined ? [] : [{ id, name: roomName }];
          });
          return { userId, name, rooms, otherRooms: roomIds.length - rooms.length };
        })
        .sort(byName),
      agents,
    });
  });
}
