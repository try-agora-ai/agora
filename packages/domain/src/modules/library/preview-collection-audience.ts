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
 * otherwise only counted (#17), and the agents that know it. Of a restricted Collection, only the agents. Read as one
 * snapshot, without locks: the change checks again under them and refuses if someone else would lose access.
 */
export async function previewCollectionAudience(
  deps: Pick<Deps, "db">,
  auth: AuthContext,
  collectionId: string,
): Promise<Result<AudienceImpact, ChangeRefusal>> {
  return deps.db.transaction(
    async (tx) => {
      const visible = await findVisibleCollection(tx, auth, collectionId);
      if (!visible) return err({ code: "collection_not_found" as const });
      if (!canMaintainCollection({ role: visible.role }, { isMaintainer: visible.isMaintainer }))
        return err({ code: "forbidden" as const });
      const agents = await listAgentsKnowing(tx, auth, collectionId);
      if (visible.record.audience !== "open") return ok({ people: [], agents });
      const granted = new Set((await listGrantRecords(tx, auth, collectionId)).map((grant) => grant.userId));
      const people = readersByAudience(await listMemberRecords(tx, auth), granted);
      const requiring = await findRoomsRequiringCollection(tx, auth, collectionId);
      const seen = new Map((await listRoomsSeenByCaller(tx, auth, requiring)).map((room) => [room.id, room]));
      const roomsOf = new Map<string, string[]>();
      for (const roomId of requiring) {
        for (const userId of await listActiveMemberIds(tx, auth, roomId))
          roomsOf.set(userId, [...(roomsOf.get(userId) ?? []), roomId]);
      }
      return ok({
        people: people
          .map(({ userId, name }) => {
            const rooms = (roomsOf.get(userId) ?? []).map((roomId) => seen.get(roomId));
            const named = rooms.flatMap((room) => (room?.visible ? [{ id: room.id, name: room.name }] : []));
            return { userId, name, rooms: named.sort(byName), otherRooms: rooms.length - named.length };
          })
          .sort(byName),
        agents,
      });
    },
    { isolationLevel: "repeatable read" },
  );
}
