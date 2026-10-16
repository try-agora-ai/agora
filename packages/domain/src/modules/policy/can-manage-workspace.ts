import type { AuthContext } from "../../platform/auth-context.ts";

/**
 * Whether the person manages the people of the workspace: sees them, invites, resends and revokes invites,
 * promotes, demotes, removes and allows creating agents. Only an Owner does (#10).
 */
export function canManageWorkspace(actor: AuthContext): boolean {
  return actor.role === "owner";
}
