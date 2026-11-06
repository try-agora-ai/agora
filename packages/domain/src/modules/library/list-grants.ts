import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { findPeopleNames } from "../identity/index.ts";
import { canMaintainCollection } from "../policy/index.ts";
import { findVisibleCollection } from "./collection-access.ts";
import { listGrantRecords } from "./grants.repo.ts";

/** A person with access to the Collection; a name is `null` once the person left the workspace. */
export type GrantView = {
  userId: string;
  name: string | null;
  grantedBy: { id: string; name: string | null };
  grantedAt: Date;
  role: string;
};

type ListGrantsError = { code: "collection_not_found" } | { code: "forbidden" };

/** Who has access to the Collection, the oldest grant first: only for whoever manages the Library (#245). */
export async function listGrants(
  deps: Pick<Deps, "db">,
  auth: AuthContext,
  collectionId: string,
): Promise<Result<GrantView[], ListGrantsError>> {
  const visible = await findVisibleCollection(deps.db, auth, collectionId);
  if (!visible) return err({ code: "collection_not_found" });
  if (!canMaintainCollection({ role: visible.role }, { isMaintainer: visible.isMaintainer }))
    return err({ code: "forbidden" });
  const grants = await listGrantRecords(deps.db, auth, collectionId);
  const names = await findPeopleNames(deps.db, auth, [
    ...new Set(grants.flatMap((grant) => [grant.userId, grant.grantedBy])),
  ]);
  return ok(
    grants.map((grant) => ({
      userId: grant.userId,
      name: names.get(grant.userId) ?? null,
      grantedBy: { id: grant.grantedBy, name: names.get(grant.grantedBy) ?? null },
      grantedAt: grant.grantedAt,
      role: grant.role,
    })),
  );
}
