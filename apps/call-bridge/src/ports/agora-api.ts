import type {
  BridgeJoinResponse,
  BridgeSpeechEndedBody,
  BridgeSpeechResponse,
  BridgeUsageBody,
  BridgeUtteranceBody,
  CallUsageResponse,
} from "@agora/contracts";

// #1216 (ADR-0140): the API, as the bridge sees it: its internal routes, with the bridge's token. The bridge has no
// database: what it knows of a call comes from here, and what it hears goes back here.

export type AgoraApi = {
  /** The calls inside a Room going on now (`call_…`). */
  listCalls(): Promise<string[]>;
  /** Where the call's room is and a token for each agent; null when the call is not going on any more. */
  joinCall(callId: string): Promise<BridgeJoinResponse | null>;
  /** Writes a person's turn to the Room; the line's `seq`, null when it was not written (they are not a member). */
  postUtterance(callId: string, utterance: BridgeUtteranceBody): Promise<number | null>;
  /**
   * #1217: waits a while for the next reply of the call to say, and takes it: no other caller gets the same one. Null
   * when none came in that while, or the call is not going on.
   */
  nextSpeech(callId: string, options: { signal: AbortSignal }): Promise<BridgeSpeechResponse | null>;
  /** #1217: the reply of `runId` (`run_…`) was said, cut or not said; the call's next turn may begin. */
  speechEnded(callId: string, runId: string, ended: BridgeSpeechEndedBody): Promise<void>;
  /**
   * #1339 (ADR-0153): the call's minutes the bridge measured; `leave` when its agents must be out. Null when the API no
   * longer knows the call: its minutes have nowhere to go.
   */
  reportUsage(callId: string, usage: BridgeUsageBody): Promise<CallUsageResponse | null>;
};

export class AgoraApiError extends Error {
  readonly status: number | null;
  constructor(operation: string, status: number | null) {
    super(`The API failed to ${operation}${status === null ? "" : ` (status ${status})`}`);
    this.name = "AgoraApiError";
    this.status = status;
  }
}
