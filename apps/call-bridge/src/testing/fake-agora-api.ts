import type { BridgeJoinResponse, BridgeUtteranceBody } from "@agora/contracts";
import type { AgoraApi } from "../ports/agora-api.ts";

/**
 * #1216: the API's internal routes faked: the calls going on and each one's agents, set by the test; each turn written
 * is kept, in order, once per key. People in `strangers` are not members: their turns are not written.
 */
export class FakeAgoraApi implements AgoraApi {
  readonly calls = new Map<string, BridgeJoinResponse>();
  readonly utterances: Array<{ callId: string } & BridgeUtteranceBody> = [];
  readonly strangers = new Set<string>();
  joins = 0;

  /** A call going on, with an agent of each name: their tokens are `token:<agent>`. */
  startCall(callId: string, agents: Array<{ agentId: string; name: string }>): void {
    this.calls.set(callId, {
      callId,
      url: "wss://media.test",
      room: callId,
      agents: agents.map((one) => ({ ...one, token: `token:${one.agentId}` })),
    });
  }

  endCall(callId: string): void {
    this.calls.delete(callId);
  }

  async listCalls(): Promise<string[]> {
    return [...this.calls.keys()];
  }

  async joinCall(callId: string): Promise<BridgeJoinResponse | null> {
    this.joins += 1;
    return this.calls.get(callId) ?? null;
  }

  async postUtterance(callId: string, utterance: BridgeUtteranceBody): Promise<number | null> {
    if (this.strangers.has(utterance.speaker)) return null;
    // As the API: a turn sent again with the same key is the line already written.
    const again = this.utterances.findIndex((one) => one.callId === callId && one.key === utterance.key);
    if (again >= 0) return again + 1;
    this.utterances.push({ callId, ...utterance });
    return this.utterances.length;
  }
}
