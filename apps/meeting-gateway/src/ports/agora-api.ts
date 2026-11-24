import type {
  CallUsageResponse,
  MeetingGatewayClaimResponse,
  MeetingGatewayState,
  MeetingGatewayUsageBody,
} from "@agora/contracts";

// #1243 (ADR-0144): the API, as the meeting gateway sees it. The gateway has no database: it asks the API for a
// meeting to attend, and tells it where it is in that meeting.

export type MeetingAssignment = MeetingGatewayClaimResponse;
export type GatewayState = MeetingGatewayState;

export type AgoraApi = {
  /** The oldest meeting waiting for a gateway, taken by this one; null when none waits or the gateway is off. */
  claim(): Promise<MeetingAssignment | null>;
  /** Tells where the gateway is in the call's meeting; `leave` when the call wants it out (or no longer knows it). */
  report(callId: string, state: GatewayState): Promise<{ leave: boolean }>;
  /**
   * #1339 (ADR-0153): the gateway's minutes in the call's meeting; `leave` when the call's agents must go (out of
   * credits). Null when the API no longer knows the call.
   */
  reportUsage(callId: string, usage: MeetingGatewayUsageBody): Promise<CallUsageResponse | null>;
};

export class AgoraApiError extends Error {
  readonly status: number | null;
  constructor(operation: string, status: number | null) {
    super(`The API failed to ${operation}${status === null ? "" : ` (status ${status})`}`);
    this.name = "AgoraApiError";
    this.status = status;
  }
}
