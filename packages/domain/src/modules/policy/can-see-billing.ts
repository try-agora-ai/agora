import type { WorkspaceRole } from "../../platform/auth-context.ts";

/**
 * Whether the person sees the workspace's billing: its credit balance, grants and ledger (ADR-0146). Only an Owner
 * for now; whether a Manager also sees it is Decision 7 of epic #1317, still open. Anyone else gets a 404.
 */
export function canSeeBilling(actor: { role: WorkspaceRole | null }): boolean {
  return actor.role === "owner";
}

/** Whether the person changes the workspace's billing: plan, payment and credit purchases (ADR-0146). Only an Owner. */
export function canManageBilling(actor: { role: WorkspaceRole | null }): boolean {
  return actor.role === "owner";
}
