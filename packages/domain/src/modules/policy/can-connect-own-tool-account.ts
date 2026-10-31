import type { WorkspaceRole } from "../../platform/auth-context.ts";

/**
 * #624 (ADR-0078): whether the person connects, or disconnects, their own account on the Tool: an active person of the
 * workspace, Owner or member, on a personal Tool still in use whose audience they are in (the whole workspace, or a
 * Collection they see). Only for themselves: nobody acts on another person's account, the Owner included. The role is
 * the one read from the database, `null` for whoever is no longer in the workspace.
 */
export function canConnectOwnToolAccount(
  person: { role: WorkspaceRole | null },
  tool: { status: "active" | "retired"; accountMode: "shared" | "personal"; inAudience: boolean },
): boolean {
  return person.role !== null && tool.status === "active" && tool.accountMode === "personal" && tool.inAudience;
}
