import {
  BridgeCallsResponse,
  BridgeJoinResponse,
  BridgeSpeechResponse,
  BridgeUtteranceResponse,
  CallUsageResponse,
} from "@agora/contracts";
import { z } from "zod";
import { type AgoraApi, AgoraApiError } from "../../ports/agora-api.ts";

/** One call to the API may take this long; the next poll or turn tries again. */
const TIMEOUT_MS = 10_000;
/** #1217: how long the API holds a wait for the next reply; the request itself may take a little longer. */
const SPEECH_WAIT_MS = 20_000;

/**
 * #1216 (ADR-0140): the API's internal routes of the call's voice bridge, over HTTP, with the bridge's token. Every
 * answer is read with the contract's schema: an answer out of it is an error, not a guess.
 */
export function createHttpAgoraApi(options: { url: string; token: string; fetch?: typeof fetch }): AgoraApi {
  const doFetch = options.fetch ?? fetch;
  const base = options.url.replace(/\/$/, "");
  async function call<S extends z.ZodType>(
    operation: string,
    path: string,
    schema: S,
    init: { method: "GET" | "POST"; body?: unknown; signal?: AbortSignal; timeoutMs?: number },
  ): Promise<z.infer<S> | null> {
    let response: Response;
    try {
      response = await doFetch(`${base}/internal/call-bridge${path}`, {
        method: init.method,
        headers: {
          authorization: `Bearer ${options.token}`,
          ...(init.body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
        signal: AbortSignal.any([
          AbortSignal.timeout(init.timeoutMs ?? TIMEOUT_MS),
          ...(init.signal === undefined ? [] : [init.signal]),
        ]),
      });
    } catch {
      throw new AgoraApiError(operation, null);
    }
    if (response.status === 404) return null;
    // #1217: nothing came while the API waited.
    if (response.status === 204) return null;
    if (!response.ok) throw new AgoraApiError(operation, response.status);
    const parsed = schema.safeParse(await response.json().catch(() => undefined));
    if (!parsed.success) throw new AgoraApiError(operation, response.status);
    return parsed.data;
  }
  return {
    async listCalls() {
      const listed = await call("list the calls", "/calls", BridgeCallsResponse, { method: "GET" });
      // The routes answer 404 when the API has no calls or no bridge configured: no call to be in.
      return listed === null ? [] : listed.calls.map((one) => one.callId);
    },
    joinCall(callId) {
      return call("join a call", `/calls/${callId}/join`, BridgeJoinResponse, { method: "POST" });
    },
    async postUtterance(callId, utterance) {
      const written = await call("write a turn", `/calls/${callId}/utterances`, BridgeUtteranceResponse, {
        method: "POST",
        body: utterance,
      });
      return written?.seq ?? null;
    },
    async nextSpeech(callId, { signal }) {
      try {
        return await call(
          "wait for a reply",
          `/calls/${callId}/speech?waitMs=${SPEECH_WAIT_MS}`,
          BridgeSpeechResponse,
          {
            method: "GET",
            signal,
            timeoutMs: SPEECH_WAIT_MS + TIMEOUT_MS,
          },
        );
      } catch (error) {
        // The session leaving ends its wait: not an error.
        if (signal.aborted) return null;
        throw error;
      }
    },
    reportUsage(callId, usage) {
      return call("report a call's usage", `/calls/${callId}/usage`, CallUsageResponse, {
        method: "POST",
        body: usage,
      });
    },
    async speechEnded(callId, runId, ended) {
      await call("end a reply", `/calls/${callId}/speech/${runId}/ended`, z.unknown(), {
        method: "POST",
        body: ended,
      });
    },
  };
}
