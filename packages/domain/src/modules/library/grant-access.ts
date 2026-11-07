import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { findActiveRole } from "../identity/index.ts";
import { type AgentReturn, insertAccessEntry } from "../rooms/index.ts";
import { agentReturns } from "./agent-return.ts";
import type { ChangeRefusal } from "./collection-access.ts";
import { logGrantChange } from "./grant-log.ts";
import { withRoomsRequiring } from "./grant-rooms.ts";
import { countActiveGrants, findOwnGrantRole, insertGrant, setGrantRole } from "./grants.repo.ts";
import { announceRoomAccess, applyRoomAccess } from "./room-access.ts";

type GrantError = ChangeRefusal | { code: "person_not_found" };

/**
 * An Owner grants a person of the workspace access to a Collection (#245), with an entry in the log of audit in the
 * same transaction. Granting to someone who already has it changes nothing and writes nothing. #304 (#3, E4, P1, P7):
 * in the same transaction, the person comes back, with `member.reinstated`, to every Room they were suspended in whose
 * entry requirement includes the Collection and which they now read whole; a Room that still asks another Collection
 * they lack keeps them suspended. #757 (ADR-0082): and an agent suspended where the grant was the last thing missing
 * comes back too.
 */
export async function grantAccess(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger">,
  auth: AuthContext,
  input: { collectionId: string; userId: string; role?: "reader" | "maintainer" },
): Promise<Result<{ granted: boolean; reinstated: number }, GrantError>> {
  const now = deps.clock.now();
  const outcome = await withRoomsRequiring<
    | { activeGrants: number; applied: Awaited<ReturnType<typeof applyRoomAccess>>; returns: AgentReturn[] }
    | null
    | "person_not_found"
  >(deps, auth, input, "suspended", async (tx, roomIds, returningRoomIds) => {
    // The workspace row is already held, so a removal of the person in progress finished before this read.
    if (!(await findActiveRole(tx, auth, input.userId))) return ok("person_not_found");
    const currentRole = await findOwnGrantRole(tx, auth, input.collectionId, input.userId);
    if (currentRole !== undefined) {
      // Omitted role preserves an existing maintainer; repeated reader grants must never demote them.
      if (input.role === undefined || currentRole === input.role) return ok(null);
      await setGrantRole(tx, auth, { ...input, role: input.role });
      await insertAccessEntry(tx, auth, {
        id: uuidv7(now),
        type: "access.granted",
        collectionId: input.collectionId,
        subjectId: input.userId,
        createdAt: now,
      });
      return ok(null);
    }
    await insertGrant(tx, auth, { id: uuidv7(now), ...input, now });
    await insertAccessEntry(tx, auth, {
      id: uuidv7(now),
      type: "access.granted",
      collectionId: input.collectionId,
      subjectId: input.userId,
      createdAt: now,
    });
    const applied = await applyRoomAccess(tx, deps, auth, {
      userId: input.userId,
      roomIds,
      author: { type: "user", id: auth.userId },
      grantedCollectionIds: [input.collectionId],
    });
    // #757 (ADR-0082): last, with the person in the Rooms they just came back to.
    const returns = await agentReturns.bringBack(tx, deps, auth, {
      roomIds: returningRoomIds,
      author: { type: "user", id: auth.userId },
    });
    return ok({ activeGrants: await countActiveGrants(tx, auth), applied, returns });
  });
  if (!outcome.ok) return outcome;
  if (outcome.value === "person_not_found") return err({ code: "person_not_found" });
  if (outcome.value === null) return ok({ granted: false, reinstated: 0 });
  logGrantChange(deps, auth, "grant", { ...input, activeGrants: outcome.value.activeGrants });
  const { reinstated } = await announceRoomAccess(deps, auth, outcome.value.applied);
  await agentReturns.announce(deps, auth, outcome.value.returns);
  return ok({ granted: true, reinstated });
}
