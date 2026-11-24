import type {
  BridgeJoinResponse,
  BridgeSpeechEndedBody,
  BridgeSpeechResponse,
  BridgeUsageBody,
  BridgeUtteranceBody,
} from "@agora/contracts";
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
  /** #1217: how many of the next turns sent fail, as an API that restarts does. */
  failPosts = 0;
  /** #1217: the replies handed to the bridge, waiting to be taken, and the end of each one it told. */
  private readonly speeches: Array<{ callId: string; speech: BridgeSpeechResponse }> = [];
  private speechArrived = Promise.withResolvers<void>();
  readonly ended: Array<{ callId: string; runId: string } & BridgeSpeechEndedBody> = [];
  /** #1339: each usage report taken, in order; `failUsage` of the next ones fail, `leave` is the answer. */
  readonly usage: Array<{ callId: string } & BridgeUsageBody> = [];
  failUsage = 0;
  leave = false;

  /** #1217: the call's workflow hands a reply of `agentId` to the bridge, as the API does once the run replied. */
  handSpeech(callId: string, speech: { runId: string; agentId: string; text: string; triggerSeq: number }): void {
    const at = new Date(0).toISOString();
    this.speeches.push({
      callId,
      speech: {
        ...speech,
        times: { lineAt: at, runQueuedAt: at, runStartedAt: at, replyPostedAt: at, handedAt: at },
      },
    });
    this.speechArrived.resolve();
    this.speechArrived = Promise.withResolvers<void>();
  }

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
    if (this.failPosts > 0) {
      this.failPosts -= 1;
      throw new Error("FakeAgoraApi: the API failed");
    }
    if (typeof utterance.speaker === "string" && this.strangers.has(utterance.speaker)) return null;
    // As the API: a turn sent again with the same key is the line already written.
    const again = this.utterances.findIndex((one) => one.callId === callId && one.key === utterance.key);
    if (again >= 0) return again + 1;
    this.utterances.push({ callId, ...utterance });
    return this.utterances.length;
  }

  async nextSpeech(callId: string, { signal }: { signal: AbortSignal }): Promise<BridgeSpeechResponse | null> {
    for (;;) {
      if (signal.aborted || !this.calls.has(callId)) return null;
      const index = this.speeches.findIndex((one) => one.callId === callId);
      const found = index >= 0 ? this.speeches.splice(index, 1)[0] : undefined;
      if (found !== undefined) return found.speech;
      const aborted = Promise.withResolvers<void>();
      signal.addEventListener("abort", () => aborted.resolve(), { once: true });
      await Promise.race([this.speechArrived.promise, aborted.promise]);
    }
  }

  async speechEnded(callId: string, runId: string, ended: BridgeSpeechEndedBody): Promise<void> {
    this.ended.push({ callId, runId, ...ended });
  }

  async reportUsage(callId: string, usage: BridgeUsageBody): Promise<{ leave: boolean } | null> {
    if (this.failUsage > 0) {
      this.failUsage -= 1;
      throw new Error("FakeAgoraApi: the API failed");
    }
    if (!this.calls.has(callId) && !this.usage.some((one) => one.callId === callId)) return null;
    this.usage.push({ callId, ...usage });
    return { leave: this.leave };
  }
}
