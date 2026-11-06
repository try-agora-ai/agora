import type { WorkspaceRole } from "../../platform/auth-context.ts";

/** ADR-0101: maintaining one Collection never grants workspace-wide Library management. */
export function canMaintainCollection(
  person: { role: WorkspaceRole | null },
  collection: { isMaintainer: boolean },
): boolean {
  return person.role !== null && (person.role === "owner" || collection.isMaintainer);
}
