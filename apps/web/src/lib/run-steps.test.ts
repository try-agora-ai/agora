import type { RoomEvent } from "@agora/contracts";
import { expect, it } from "vitest";
import { runStepLines } from "./run-steps.ts";

// #626 review (N2): a request for the requester's own account is a step of the run as one, not as an approval.

const RUN = "run_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1";
const APPROVAL = "approval_0199e5c2-7f3a-7b4c-8d5e-6f708192a3f1";
const ANA = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4";
const at = (seq: number) => ({
  seq,
  eventId: `0199e5c2-7f3a-7b4c-8d5e-${String(seq).padStart(12, "0")}`,
  createdAt: "2026-10-26T14:02:00.000Z",
});
const requested = (needsAccount: boolean): RoomEvent => ({
  ...at(1),
  type: "approval.requested",
  author: { type: "agent", id: "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e1" },
  payload: {
    approvalId: APPROVAL,
    runId: RUN,
    requestedBy: ANA,
    toolId: "tool_0199e5c2-7f3a-7b4c-8d5e-6f708192a3f2",
    toolName: "GitHub",
    operation: "list_issues",
    args: {},
    expiresAt: "2026-10-27T14:02:00.000Z",
    ...(needsAccount && { accountOwner: ANA, needsAccount: true as const }),
  },
});
const ids = { approvalId: APPROVAL, runId: RUN };
const AFTER: Record<string, RoomEvent[]> = {
  pending: [],
  approved: [{ ...at(2), type: "approval.approved", author: { type: "user", id: ANA }, payload: ids }],
  declined: [{ ...at(2), type: "approval.declined", author: { type: "user", id: ANA }, payload: ids }],
  expired: [{ ...at(2), type: "approval.expired", author: { type: "system" }, payload: ids }],
  cancelled: [
    { ...at(2), type: "approval.cancelled", author: { type: "system" }, payload: { ...ids, stoppedBy: ANA } },
  ],
};

// fails if: a request for an account reads as an approval among the steps, or a write's request as one for an account
it.each([
  ["pending", "Waiting for an account", "Waiting for approval"],
  ["approved", "Connected", "Approved"],
  ["declined", "Dismissed", "Declined"],
  ["expired", "Expired", "Expired"],
  ["cancelled", "Not needed", "Not needed"],
])("a request %s is a step as an account's, %s, or as a write's, %s", (after, account, write) => {
  const lines = (needsAccount: boolean) => runStepLines(RUN, [requested(needsAccount), ...(AFTER[after] ?? [])], [], 0);

  expect([lines(true), lines(false)]).toEqual([
    [`GitHub · list_issues · ${account}`],
    [`GitHub · list_issues · ${write}`],
  ]);
});
