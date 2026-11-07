import type { AuthContext } from "../../platform/auth-context.ts";

/**
 * Whether the person chooses, in Manage → Models, the providers and models the workspace's agents may use and the
 * default of a new agent (#950). Only an Owner does: it changes what every person who builds agents can pick.
 */
export function canManageModels(actor: AuthContext): boolean {
  return actor.role === "owner";
}
