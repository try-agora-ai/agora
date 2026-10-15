import type { AuthContext } from "../../platform/auth-context.ts";

/** What the policy needs to know about a person and a Room. `membership` is `null` when they are not in it. */
export type RoomAccessFacts = {
  membership: RoomMembershipFact | null;
};
export type RoomMembershipFact = { role: "admin" | "member"; status: "active" };

/**
 * Whether the person reads the Room: only an active member does. Being Owner of the workspace does not count
 * yet; the Owner's access, with each opening recorded, comes with its own issue.
 */
export function canReadRoom<F extends RoomAccessFacts>(
  _actor: AuthContext,
  facts: F,
): facts is F & { membership: RoomMembershipFact } {
  return facts.membership?.status === "active";
}
