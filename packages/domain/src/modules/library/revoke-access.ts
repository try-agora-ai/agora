import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { ok, type Result } from "../../platform/result.ts";
import { insertAccessEntry } from "../rooms/index.ts";
import { type ChangeRefusal, holdCollectionForChange } from "./collection-access.ts";
import { logGrantChange } from "./grant-log.ts";
import { countActiveGrants, markGrantRevoked } from "./grants.repo.ts";

/**
 * An Owner revokes a person's access to a Collection (#245): the grant is marked revoked (ADR-0024), with an entry in
 * the log of audit in the same transaction. Revoking an access the person does not have changes nothing and writes
 * nothing; a person who already left the workspace can still lose it.
 */
export async function revokeAccess(
  deps: Pick<Deps, "db" | "clock" | "logger">,
  auth: AuthContext,
  input: { collectionId: string; userId: string },
): Promise<Result<{ revoked: boolean }, ChangeRefusal>> {
  const now = deps.clock.now();
  const outcome = await deps.db.transaction(async (tx) => {
    const held = await holdCollectionForChange(tx, auth, input.collectionId);
    if (!held.ok) return held;
    if (!(await markGrantRevoked(tx, auth, { ...input, now }))) return ok({ activeGrants: null });
    await insertAccessEntry(tx, auth, {
      id: uuidv7(now),
      type: "access.revoked",
      collectionId: input.collectionId,
      subjectId: input.userId,
      createdAt: now,
    });
    return ok({ activeGrants: await countActiveGrants(tx, auth) });
  });
  if (!outcome.ok) return outcome;
  const { activeGrants } = outcome.value;
  if (activeGrants === null) return ok({ revoked: false });
  logGrantChange(deps, auth, "revoke", { ...input, activeGrants });
  return ok({ revoked: true });
}
