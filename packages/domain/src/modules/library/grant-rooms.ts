import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { ok, type Result } from "../../platform/result.ts";
import { listActiveMemberIds } from "../rooms/index.ts";
import { findRoomsWaitingFor, holdWaitingAgents, knowledgeOfWaitingAgents } from "./agent-return.ts";
import { type ChangeRefusal, holdCollectionForChange } from "./collection-access.ts";
import { lockGrantsForReturn, lockGrantsOfPerson } from "./grants.repo.ts";
import { findRoomsRequiring, lockRooms } from "./room-access.ts";

// A grant or revoke that keeps meeting a new Room at each try is a bug, not a race: it fails loudly.
const MAX_TRIES = 5;

/**
 * #304: runs `change` of a person's grant to a Collection in one transaction holding, in the order of ADR-0026, the
 * workspace's row `FOR SHARE`, then the Rooms whose entry requirement includes the Collection and where the person is
 * `status` (`FOR UPDATE`, by id), with those where a suspended agent waits for it when a grant may bring it back, then
 * the Collection's row `FOR UPDATE`, then every active grant of the person
 * (`FOR UPDATE`, by id), before `change` alters any. The Rooms are read before their locks; if,
 * once the grants are held, another one requires it (a link, or the person's entry, committed in between), the
 * transaction ends without writing and starts again.
 */
export async function withRoomsRequiring<T>(
  deps: Pick<Deps, "db">,
  auth: AuthContext,
  input: { collectionId: string; userId: string },
  status: "active" | "suspended",
  change: (
    tx: Tx,
    roomIds: string[],
    returning: { roomIds: string[]; agentIds: string[] },
  ) => Promise<Result<T, ChangeRefusal>>,
): Promise<Result<T, ChangeRefusal>> {
  // #757 (ADR-0082): a grant also holds the Rooms where an agent suspended waits for this Collection, a revoke does not:
  // what it takes away cannot complete a Room.
  const waitingIn = (tx: Tx) => (status === "suspended" ? findRoomsWaitingFor(tx, auth, input) : []);
  for (let tries = 1; ; tries += 1) {
    const outcome = await deps.db.transaction(
      async (tx): Promise<Result<{ again: true } | { value: T }, ChangeRefusal>> => {
        let roomIds: string[] = [];
        let locked: string[] = [];
        let known: string[] = [];
        let agentIds: string[] = [];
        const held = await holdCollectionForChange(tx, auth, input.collectionId, async () => {
          roomIds = await findRoomsRequiring(tx, auth, input, status);
          locked = [...new Set([...roomIds, ...(await waitingIn(tx))])].sort();
          // ADR-0026: the agents before the Rooms, as an edit takes them.
          if (status === "suspended") agentIds = await holdWaitingAgents(tx, auth, locked);
          await lockRooms(tx, auth, locked);
          known = status === "suspended" ? await knowledgeOfWaitingAgents(tx, auth, locked) : [];
          return known;
        });
        if (!held.ok) return held;
        // Last, and before any grant changes: two changes of the same person queue here.
        if (known.length === 0) await lockGrantsOfPerson(tx, auth, input.userId);
        else {
          const userIds = [];
          for (const roomId of locked) userIds.push(...(await listActiveMemberIds(tx, auth, roomId)));
          await lockGrantsForReturn(tx, auth, { userId: input.userId, collectionIds: known, userIds });
        }
        // Read again only now: an entry of the person, or a link, holds the grants and may have committed in between;
        // one that has not yet waits for this one.
        const lockedSet = new Set(locked);
        const now = [...(await findRoomsRequiring(tx, auth, input, status)), ...(await waitingIn(tx))];
        // A Room no longer among them (the person left it, or was suspended) changes nothing: `change` skips it.
        if (now.some((roomId) => !lockedSet.has(roomId))) return ok({ again: true });
        const changed = await change(tx, roomIds, { roomIds: locked, agentIds });
        return changed.ok ? ok({ value: changed.value }) : changed;
      },
    );
    if (!outcome.ok) return outcome;
    if ("value" in outcome.value) return ok(outcome.value.value);
    if (tries >= MAX_TRIES) throw new Error("the Rooms requiring the Collection kept changing while a grant changed");
  }
}
