import type { AuthContext } from "../../platform/auth-context.ts";

/**
 * Whether the person sees Runs, in Manage (#22): every run of the workspace, who asked for it and what it cost. Only an
 * Owner does, the role with access to all of the workspace's content.
 */
export function canSeeRuns(actor: AuthContext, facts?: { personal: boolean }): boolean {
  return actor.role === "owner" && facts?.personal !== true;
}
