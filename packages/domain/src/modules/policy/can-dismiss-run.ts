import type { AuthContext } from "../../platform/auth-context.ts";
import type { RoomAccessFacts } from "./can-read-room.ts";

/** What the policy needs to know about a run whose Room line someone dismisses: who asked for it. */
export type RunDismissFacts = RoomAccessFacts & { requestedBy: string };

/**
 * Whether the person dismisses, for everyone in the Room, the line of a run that stopped at a limit or failed (#20,
 * founder's decision on #103): who asked for the run and the Room's admins, while active members of it. An Owner who
 * only reads the Room does not.
 */
export function canDismissRun(actor: AuthContext, facts: RunDismissFacts): boolean {
  if (facts.membership?.status !== "active") return false;
  return facts.membership.role === "admin" || facts.requestedBy === actor.userId;
}
