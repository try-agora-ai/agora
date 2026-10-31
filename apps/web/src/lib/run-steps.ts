import type { RoomEvent } from "@agora/contracts";
import { ACCOUNT_REQUEST_LABELS, accountRequestState } from "./account-requests.ts";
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
 * steps it took; #667, before them, the calls the run made, as recorded. Nothing a Tool answered.
 */
type ToolCall = {
  kind: "search" | "operation" | "wait";
  toolName: string | null;
  operation: string | null;
  outcome: string;
};

/**
 * #667: a call of the run as a step: a search, a wait, or a Tool's operation, with how it ended when it did not end
 * well. A write that asked for the Room's approval is left to the line of its approval.
 */
function callLine(call: ToolCall): string[] {
  const how = call.outcome === "ok" || call.outcome === "found" ? "" : ` · ${call.outcome.replaceAll("_", " ")}`;
  if (call.kind === "search")
    return [`Searched the Library${call.outcome === "found" || call.outcome === "empty" ? "" : how}`];
  if (call.kind === "wait") return [`Waited for another run${call.outcome === "answered" ? "" : how}`];
  if (call.outcome === "needs_approval") return [];
  return [`${call.toolName} · ${call.operation}${how}`];
}

/** #626 review (N2): a request for an account says where it stands as one, not as an approval. */
function stateOf(request: Extract<RoomEvent, { type: "approval.requested" }>, events: RoomEvent[]): string {
  const { state } = approvalAfter(request, events);
  return request.payload.needsAccount ? ACCOUNT_REQUEST_LABELS[accountRequestState(state)] : STATES[state];
}

export function runStepLines(
  runId: string,
  events: RoomEvent[],
  cited: Array<{ title: string }>,
  steps: number,
  calls: ToolCall[] = [],
): string[] {
  const actions = events.flatMap((event) =>
    event.type === "approval.requested" && event.payload.runId === runId
      ? [`${event.payload.toolName} · ${event.payload.operation} · ${stateOf(event, events)}`]
      : [],
  );
  const sources = [...new Set(cited.map((citation) => citation.title))].map((title) => `Searched ${title}`);
  return [
    ...calls.flatMap(callLine),
    ...actions,
    ...sources,
    ...(steps > 0 ? [`${steps} ${steps === 1 ? "step" : "steps"}`] : []),
  ];
}
