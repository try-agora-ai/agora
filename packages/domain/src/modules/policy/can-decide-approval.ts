import type { RoomAccessFacts } from "./can-read-room.ts";

/** #386: who would decide an approval: a person, or an agent, which never may. */
export type ApprovalActor = { type: "user"; userId: string } | { type: "agent"; agentId: string };

/**
 * #386 (P9 of epic #4): whether the actor approves or declines a write an agent's run asked the Room for: any active
 * member of the Room, who asked for the run included; an agent never, and neither an Owner who only reads the Room nor
 * a suspended member. Whether the approval is still pending and in its time is the transition's, which moves it once.
 */
export function canDecideApproval(actor: ApprovalActor, facts: RoomAccessFacts): boolean {
  return actor.type === "user" && facts.membership?.status === "active";
}
