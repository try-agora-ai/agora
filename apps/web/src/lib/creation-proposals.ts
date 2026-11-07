import type { RoomEvent } from "@agora/contracts";

export type ProposalEvent = Extract<RoomEvent, { type: "creation.proposed" }>;
type CreatedItem = Extract<RoomEvent, { type: "creation.completed" }>["payload"]["item"];

export type ProposalState = { state: "open" } | { state: "created"; item: CreatedItem } | { state: "declined" };

/** #848: where the proposal is, from the log: open until its one decision (the ADR that amends ADR-0083). */
export function proposalAfter(proposal: ProposalEvent, events: RoomEvent[]): ProposalState {
  for (const event of events) {
    if (event.type !== "creation.completed" && event.type !== "creation.declined") continue;
    if (event.payload.proposalId !== proposal.payload.proposalId) continue;
    return event.type === "creation.declined" ? { state: "declined" } : { state: "created", item: event.payload.item };
  }
  return { state: "open" };
}
