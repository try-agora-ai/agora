import type { RoomEvent } from "@agora/contracts";

type Request = Extract<RoomEvent, { type: "approval.requested" }>;
export type ApprovalState =
  | "pending"
  | "approved"
  | "running"
  | "done"
  | "failed"
  | "interrupted"
  | "notAllowed"
  | "declined"
  | "expired"
  | "notNeeded";

/** Project only events after this request: a run may ask for several approvals in succession. */
export function approvalAfter(request: Request, events: RoomEvent[]) {
  // ADR-0119: a request a standing rule approved starts approved, by who made the rule.
  const rule = request.payload.rule;
  // ADR-0168: one the agent's "Read and write" level ran starts approved too, by the Owner who set the level.
  const byLevel = request.payload.byLevel;
  let state: ApprovalState = rule || byLevel ? "approved" : "pending";
  let decidedBy: string | undefined = rule?.createdBy ?? byLevel?.grantedBy;
  let decidedAt: string | undefined = rule || byLevel ? request.createdAt : undefined;
  /** Launch pack: why it was declined, when the person said. */
  let reason: string | undefined;
  /** ADR-0119: the approval also made a rule, for this Room or every Room. */
  let alwaysAllowed: "room" | "everywhere" | undefined;
  let stoppedBy: string | undefined;
  let finishedAt: string | undefined;
  // #493: on an interruption, whether the Tool was called first; absent when its writer did not know.
  let toolCalled: boolean | undefined;
  for (const event of events) {
    if (event.seq <= request.seq) continue;
    if ("approvalId" in event.payload && event.payload.approvalId === request.payload.approvalId) {
      switch (event.type) {
        case "approval.approved":
        case "approval.declined":
          state = event.type === "approval.approved" ? "approved" : "declined";
          decidedBy = event.author.id;
          decidedAt = event.createdAt;
          if (event.type === "approval.declined") reason = event.payload.reason;
          else alwaysAllowed = event.payload.rule?.scope;
          break;
        case "approval.cancelled":
          state = "notNeeded";
          stoppedBy = event.payload.stoppedBy;
          break;
        case "approval.expired":
          state = "expired";
          break;
        case "action.finished":
          state = (
            { executed: "done", failed: "failed", interrupted: "interrupted", not_allowed: "notAllowed" } as const
          )[event.payload.status];
          finishedAt = event.createdAt;
          toolCalled = event.payload.toolCalled;
          break;
      }
    }
    if (event.type === "run.state_changed" && event.payload.runId === request.payload.runId) {
      if (state === "approved" && event.payload.status === "working") state = "running";
      if (
        (state === "pending" || state === "expired") &&
        event.payload.status === "cancelled" &&
        event.payload.reason === "stopped"
      ) {
        state = "notNeeded";
        stoppedBy = event.payload.stoppedBy;
      }
    }
  }
  return {
    state,
    decidedBy,
    decidedAt,
    finishedAt,
    stoppedBy,
    toolCalled,
    reason,
    alwaysAllowed,
    byRule: rule !== undefined,
    byLevel: byLevel !== undefined,
  };
}
