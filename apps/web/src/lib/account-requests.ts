import type { ApprovalState } from "./approvals.ts";

/** #626: where a request for the requester's own account stands, as its card and the run's steps say it. */
export type AccountRequestState = "pending" | "connected" | "dismissed" | "expired" | "notNeeded";

/** An approval's state, as the request for an account it is: approved by a connection, declined by a dismissal. */
export const accountRequestState = (state: ApprovalState): AccountRequestState =>
  state === "pending" || state === "expired" || state === "notNeeded"
    ? state
    : state === "declined"
      ? "dismissed"
      : "connected";

export const ACCOUNT_REQUEST_LABELS: Record<AccountRequestState, string> = {
  pending: "Waiting for an account",
  connected: "Connected",
  dismissed: "Dismissed",
  expired: "Expired",
  notNeeded: "Not needed",
};
