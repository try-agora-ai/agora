import type { AuthContext } from "../../platform/auth-context.ts";

/**
 * ADR-0135: whether the person opens a direct message with `other`: any active person of the workspace, with another
 * active person of the same workspace (`workspaceId` is where `other` was found active, `null` when nowhere). Never
 * with themself (`self`), whose place to talk alone is the personal chat. Anyone else reads as a person who does not
 * exist (`not_found`).
 */
export function canStartDirectMessage(
  actor: AuthContext,
  other: { userId: string; workspaceId: string | null },
): "allowed" | "self" | "not_found" {
  if (other.userId === actor.userId) return "self";
  return other.workspaceId === actor.workspaceId ? "allowed" : "not_found";
}
