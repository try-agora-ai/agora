import type { RoomEvent } from "@agora/contracts";
import { type ApprovalState, approvalAfter } from "./approvals.ts";

const STATES: Record<ApprovalState, string> = {
  pending: "Waiting for approval",
  approved: "Approved",
  running: "Running",
  done: "Done",
  failed: "Failed",
  interrupted: "Interrupted",
  notAllowed: "Not allowed",
  declined: "Declined",
  expired: "Expired",
  notNeeded: "Not needed",
};

/**
 * #666: the steps of a run as its reply's header lists them, from what the Room already holds: each action it asked
 * the Room to approve (#386), by Tool, operation and how it ended; each source its reply cites, once; and how many
 * steps it took. Nothing a Tool answered. The reads a run made with its Tools are not recorded yet (#667).
 */
export function runStepLines(
  runId: string,
  events: RoomEvent[],
  cited: Array<{ title: string }>,
  steps: number,
): string[] {
  const actions = events.flatMap((event) =>
    event.type === "approval.requested" && event.payload.runId === runId
      ? [`${event.payload.toolName} · ${event.payload.operation} · ${STATES[approvalAfter(event, events).state]}`]
      : [],
  );
  const sources = [...new Set(cited.map((citation) => citation.title))].map((title) => `Searched ${title}`);
  return [...actions, ...sources, ...(steps > 0 ? [`${steps} ${steps === 1 ? "step" : "steps"}`] : [])];
}
