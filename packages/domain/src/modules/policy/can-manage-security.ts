import type { WorkspaceRole } from "../../platform/auth-context.ts";

/**
 * Whether the person reads and changes Manage → Security, the workspace's verified domains (#997): only an Owner. A
 * Manager does not (ADR-0107): a verified domain is what auto-join and SSO will trust. Security reads the role from the
 * database, `null` for a person who left the workspace.
 */
export function canManageSecurity(actor: { role: WorkspaceRole | null }): boolean {
  return actor.role === "owner";
}
