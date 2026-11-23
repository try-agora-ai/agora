import type { BridgeJoinResponse, BridgeUtteranceBody } from "@agora/contracts";

// #1216 (ADR-0140): the API, as the bridge sees it: its internal routes, with the bridge's token. The bridge has no
// database: what it knows of a call comes from here, and what it hears goes back here.

export type AgoraApi = {
  /** The calls inside a Room going on now (`call_…`). */
  listCalls(): Promise<string[]>;
  /** Where the call's room is and a token for each agent; null when the call is not going on any more. */
  joinCall(callId: string): Promise<BridgeJoinResponse | null>;
  /** Writes a person's turn to the Room; the line's `seq`, null when it was not written (they are not a member). */
  postUtterance(callId: string, utterance: BridgeUtteranceBody): Promise<number | null>;
};

export class AgoraApiError extends Error {
  readonly status: number | null;
  constructor(operation: string, status: number | null) {
    super(`The API failed to ${operation}${status === null ? "" : ` (status ${status})`}`);
    this.name = "AgoraApiError";
    this.status = status;
  }
}
