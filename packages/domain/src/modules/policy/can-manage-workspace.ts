import type { AuthContext } from "../../platform/auth-context.ts";

/**
 * Whether the person assigns the roles of the workspace (Owner, Manager, member) and allows creating agents: only an
 * Owner does (#10, #952). Seeing People, inviting and removing members is `canManagePeople`, open to a Manager too.
 */
export function canManageWorkspace(actor: AuthContext): boolean {
  return actor.role === "owner";
}
