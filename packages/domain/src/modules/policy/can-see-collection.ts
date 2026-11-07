import type { WorkspaceRole } from "../../platform/auth-context.ts";

/**
 * Whether the person lists and opens the Collection (#245): an Owner sees every Collection of the workspace; a member,
 * open ones and the ones they hold an active grant to (ADR-0101). Whoever cannot see it gets the answer of one that does not exist.
 */
export function canSeeCollection(
  person: { role: WorkspaceRole | null },
  collection: { hasActiveGrant: boolean; audience?: string },
): boolean {
  return (
    person.role !== null && (person.role === "owner" || collection.audience === "open" || collection.hasActiveGrant)
  );
}
