import type { AuthContext } from "../../platform/auth-context.ts";

/**
 * ADR-0137: whether the person sees `person`'s photo: only when both are active in the same workspace (`workspaceId` is
 * where `person` was found active, `null` when nowhere). Anyone else reads as a photo that does not exist.
 */
export function canSeePersonPhoto(actor: AuthContext, person: { workspaceId: string | null }): boolean {
  return person.workspaceId === actor.workspaceId;
}
