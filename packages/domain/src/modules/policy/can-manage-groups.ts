import type { WorkspaceRole } from "../../platform/auth-context.ts";

/**
 * ADR-0105: who creates, renames and removes the workspace's groups and changes who is in them. Only an Owner for now;
 * the Manager of #952 joins here. The role is the one read from the database, not the session's.
 */
export function canManageGroups(person: { role: WorkspaceRole | null }): boolean {
  return person.role === "owner";
}
