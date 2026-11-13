import type { AuthContext } from "../../platform/auth-context.ts";

/**
 * Whether the person sees and changes the first-run setup of the workspace (the onboarding steps and the checklist):
 * only an Owner, who created it. Creating the agents of a team template is `canManageAgents`, as any agent (#948).
 */
export function canSetUpWorkspace(actor: Pick<AuthContext, "role">): boolean {
  return actor.role === "owner";
}
