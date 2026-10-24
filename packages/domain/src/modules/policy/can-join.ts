import { type CollectionAccessFacts, missingCollections } from "./missing-collections.ts";

/**
 * The person who would enter the Room: the workspace they were found in (`null` when not found), their participation
 * in the Room, active or suspended (`null` when they are not in it), and what Collections they read.
 */
export type JoinPerson = {
  workspaceId: string | null;
  membership: { status: "active" | "suspended" } | null;
  access: CollectionAccessFacts;
};
export type JoinDecision =
  | { allowed: true }
  | { allowed: false; reason: "not_in_workspace" | "already_a_member" }
  | { allowed: false; reason: "missing_access"; collectionIds: string[] };

/**
 * Whether a person may enter the Room, whoever brings them in. Every entry goes through here (#14): the person is of
 * the Room's workspace, not in it yet (a suspended member is in it), and reads every Collection of its entry
 * requirement (#303, ADR-0053); the refusal says which they lack.
 */
export function canJoin(
  person: JoinPerson,
  room: { workspaceId: string; entryRequirement: readonly string[] },
): JoinDecision {
  if (person.workspaceId !== room.workspaceId) return { allowed: false, reason: "not_in_workspace" };
  if (person.membership !== null) return { allowed: false, reason: "already_a_member" };
  const missing = missingCollections(person.access, room.entryRequirement);
  if (missing.length > 0) return { allowed: false, reason: "missing_access", collectionIds: missing };
  return { allowed: true };
}
