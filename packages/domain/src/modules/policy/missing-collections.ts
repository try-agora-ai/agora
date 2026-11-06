import type { WorkspaceRole } from "../../platform/auth-context.ts";

/**
 * What the policy needs to know about whether a person reads Collections: their role in the workspace as it is now
 * (`null` when they left it) and the Collections they hold an active grant to or read through the open audience (ADR-0101).
 */
export type CollectionAccessFacts = {
  role: WorkspaceRole | null;
  grantedCollectionIds: readonly string[];
  openCollectionIds?: readonly string[];
};

/**
 * The Collections of `required` the person does not read (#301), in the order of `required`: none for an Owner, who
 * reads every Collection by role; for a member, those without an active grant; all of them for a person no longer in
 * the workspace. With the Room's entry requirement as `required`, it is what the person lacks to be in the Room.
 */
export function missingCollections(person: CollectionAccessFacts, required: readonly string[]): string[] {
  if (person.role === "owner") return [];
  if (person.role === null) return [...required];
  const granted = new Set(person.grantedCollectionIds);
  person.openCollectionIds?.forEach((collectionId) => {
    granted.add(collectionId);
  });
  return required.filter((collectionId) => !granted.has(collectionId));
}
