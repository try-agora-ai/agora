import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { findActiveRole } from "../identity/index.ts";
import { insertAccessEntry } from "../rooms/index.ts";
import { type ChangeRefusal, holdCollectionForChange } from "./collection-access.ts";
import { logGrantChange } from "./grant-log.ts";
import { countActiveGrants, hasActiveGrant, insertGrant } from "./grants.repo.ts";

type GrantError = ChangeRefusal | { code: "person_not_found" };

/**
 * An Owner grants a person of the workspace access to a Collection (#245), with an entry in the log of audit in the
 * same transaction. Granting to someone who already has it changes nothing and writes nothing.
 */
export async function grantAccess(
  deps: Pick<Deps, "db" | "clock" | "logger">,
  auth: AuthContext,
  input: { collectionId: string; userId: string },
): Promise<Result<{ granted: boolean }, GrantError>> {
  const now = deps.clock.now();
  const outcome = await deps.db.transaction(async (tx) => {
    // The Collection row is locked: two grants to it take turns, so the second one sees the first.
    const held = await holdCollectionForChange(tx, auth, input.collectionId);
    if (!held.ok) return held;
    // The workspace row is already held, so a removal of the person in progress finished before this read.
    if (!(await findActiveRole(tx, auth, input.userId))) return err({ code: "person_not_found" as const });
    if (await hasActiveGrant(tx, auth, input.collectionId, input.userId)) return ok({ activeGrants: null });
    await insertGrant(tx, auth, { id: uuidv7(now), ...input, now });
    await insertAccessEntry(tx, auth, {
      id: uuidv7(now),
      type: "access.granted",
      collectionId: input.collectionId,
      subjectId: input.userId,
      createdAt: now,
    });
    return ok({ activeGrants: await countActiveGrants(tx, auth) });
  });
  if (!outcome.ok) return outcome;
  const { activeGrants } = outcome.value;
  if (activeGrants === null) return ok({ granted: false });
  logGrantChange(deps, auth, "grant", { ...input, activeGrants });
  return ok({ granted: true });
}
