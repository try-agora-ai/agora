import type { WorkspaceRole } from "../../platform/auth-context.ts";

/**
 * Whether the person lists and opens the Collection (#245): an Owner sees every Collection of the workspace; a member,
 * only the ones they hold an active grant to. Whoever cannot see it gets the answer of one that does not exist.
 */
export function canSeeCollection(person: { role: WorkspaceRole }, collection: { hasActiveGrant: boolean }): boolean {
  return person.role === "owner" || collection.hasActiveGrant;
}
