import type { RoomAccessFacts } from "./can-read-room.ts";

/** #386: who would decide an approval: a person, or an agent, which never may. */
export type ApprovalActor = { type: "user"; userId: string } | { type: "agent"; agentId: string };

/**
 * #386 (P9 of epic #4): whether the actor approves or declines a write an agent's run asked the Room for: any active
 * member of the Room, who asked for the run included; an agent never, and neither an Owner who only reads the Room nor
 * a suspended member. Whether the approval is still pending and in its time is the transition's, which moves it once.
 * #625 (D2, ADR-0078): a write with a person's own account, on a personal Tool, only that person decides: `accountOwner`
 * is who asked for the run then; `null` for a shared Tool.
 */
export function canDecideApproval(
  actor: ApprovalActor,
  facts: RoomAccessFacts,
  write: { accountOwner: string | null } = { accountOwner: null },
): boolean {
  if (actor.type !== "user" || facts.membership?.status !== "active") return false;
  return write.accountOwner === null || write.accountOwner === actor.userId;
}
