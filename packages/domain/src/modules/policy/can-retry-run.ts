import type { AuthContext } from "../../platform/auth-context.ts";
import type { RoomAccessFacts } from "./can-read-room.ts";

/** What the policy needs to know about a run someone launches again: who asked for it. */
export type RunRetryFacts = RoomAccessFacts & { requestedBy: string };

/**
 * Whether the person launches again, with "Try again", a run that failed or stopped at a limit (#233, founder's
 * decision of 2026-10-17): who asked for the run and the Room's admins, while active members of it, the same people
 * who may dismiss its line. An Owner who only reads the Room does not.
 */
export function canRetryRun(actor: AuthContext, facts: RunRetryFacts): boolean {
  if (facts.membership?.status !== "active") return false;
  return facts.membership.role === "admin" || facts.requestedBy === actor.userId;
}
