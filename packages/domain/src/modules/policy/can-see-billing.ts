import type { WorkspaceRole } from "../../platform/auth-context.ts";

/**
 * Whether the person sees the workspace's billing: its plan, credit balance, grants, the cycle's consumption, storage,
 * the warnings and each agent's caps (ADR-0146, ADR-0153). An Owner and a Manager (#1378); anyone else gets a 404. The
 * payment data and the money are `canManageBilling`'s.
 */
export function canSeeBilling(actor: { role: WorkspaceRole | null }): boolean {
  return actor.role === "owner" || actor.role === "manager";
}

/** #1378 (ADR-0164): whether the person sets an agent's credit caps. An Owner and a Manager. */
export function canManageAgentCaps(actor: { role: WorkspaceRole | null }): boolean {
  return actor.role === "owner" || actor.role === "manager";
}

/**
 * Whether the person handles the workspace's payment: subscribing, changing the plan, the provider's portal and
 * invoices, top-ups and the automatic top-up, and what anything costs in dollars (ADR-0146, ADR-0153). Only an Owner.
 */
export function canManageBilling(actor: { role: WorkspaceRole | null }): boolean {
  return actor.role === "owner";
}
