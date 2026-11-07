import type { WorkspaceRole } from "../../platform/auth-context.ts";
import type { CollectionAccessFacts } from "../policy/index.ts";

/** The facts for one person from a workspace-scoped batch; absent membership or grants never imply access. */
export function collectionAccessFor(
  userId: string,
  roles: ReadonlyMap<string, WorkspaceRole>,
  grants: ReadonlyMap<string, string[]>,
  openCollectionIds: string[],
): CollectionAccessFacts {
  return { role: roles.get(userId) ?? null, grantedCollectionIds: grants.get(userId) ?? [], openCollectionIds };
}
