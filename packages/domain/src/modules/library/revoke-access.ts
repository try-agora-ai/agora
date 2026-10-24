import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { ok, type Result } from "../../platform/result.ts";
import { insertAccessEntry } from "../rooms/index.ts";
import type { ChangeRefusal } from "./collection-access.ts";
import { logGrantChange } from "./grant-log.ts";
import { withRoomsRequiring } from "./grant-rooms.ts";
import { countActiveGrants, markGrantRevoked } from "./grants.repo.ts";
import { announceRoomAccess, applyRoomAccess } from "./room-access.ts";

/**
 * An Owner revokes a person's access to a Collection (#245): the grant is marked revoked (ADR-0024), with an entry in
 * the log of audit in the same transaction. Revoking an access the person does not have changes nothing and writes
 * nothing; a person who already left the workspace can still lose it. #304 (#3, E4): in the same transaction, the
 * person is suspended in every Room whose entry requirement includes the Collection, with `member.suspended` there.
 */
export async function revokeAccess(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger">,
  auth: AuthContext,
  input: { collectionId: string; userId: string },
): Promise<Result<{ revoked: boolean; suspended: number }, ChangeRefusal>> {
  const now = deps.clock.now();
  const outcome = await withRoomsRequiring(deps, auth, input, "active", async (tx, roomIds) => {
    if (!(await markGrantRevoked(tx, auth, { ...input, now }))) return ok(null);
    await insertAccessEntry(tx, auth, {
      id: uuidv7(now),
      type: "access.revoked",
      collectionId: input.collectionId,
      subjectId: input.userId,
      createdAt: now,
    });
    const applied = await applyRoomAccess(tx, deps, auth, {
      userId: input.userId,
      roomIds,
      author: { type: "user", id: auth.userId },
    });
    return ok({ activeGrants: await countActiveGrants(tx, auth), applied });
  });
  if (!outcome.ok) return outcome;
  if (outcome.value === null) return ok({ revoked: false, suspended: 0 });
  logGrantChange(deps, auth, "revoke", { ...input, activeGrants: outcome.value.activeGrants });
  const { suspended } = await announceRoomAccess(deps, auth, outcome.value.applied);
  return ok({ revoked: true, suspended });
}
