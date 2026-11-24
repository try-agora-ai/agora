import { CallUsageResponse, MeetingGatewayClaimResponse, MeetingGatewayStateResponse } from "@agora/contracts";
import type { z } from "zod";
import { type AgoraApi, AgoraApiError } from "../../ports/agora-api.ts";

/** One call to the API may take this long; the next poll or report tries again. */
const TIMEOUT_MS = 10_000;

/**
 * #1243 (ADR-0144): the API's internal routes of the meeting gateway, over HTTP, with the gateway's token. Every answer
 * is read with the contract's schema: an answer out of it is an error, not a guess.
 */
export function createHttpAgoraApi(options: { url: string; token: string; fetch?: typeof fetch }): AgoraApi {
  const doFetch = options.fetch ?? fetch;
  const base = options.url.replace(/\/$/, "");
  async function call<S extends z.ZodType>(
    operation: string,
    path: string,
    schema: S,
    body?: unknown,
  ): Promise<z.infer<S> | null> {
    let response: Response;
    try {
      response = await doFetch(`${base}/internal/meeting-gateway${path}`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${options.token}`,
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new AgoraApiError(operation, null);
    }
    // 404: the API has no gateway configured, or no longer knows the call; 204: no meeting waits.
    if (response.status === 404 || response.status === 204) return null;
    if (!response.ok) throw new AgoraApiError(operation, response.status);
    const parsed = schema.safeParse(await response.json().catch(() => undefined));
    if (!parsed.success) throw new AgoraApiError(operation, response.status);
    return parsed.data;
  }
  return {
    claim: () => call("claim a meeting", "/meetings/claim", MeetingGatewayClaimResponse),
    async report(callId, state) {
      const answer = await call("take a state", `/calls/${callId}/state`, MeetingGatewayStateResponse, { state });
      // A call the API no longer knows is one to leave.
      return answer ?? { leave: true };
    },
    reportUsage(callId, usage) {
      return call("take the minutes", `/calls/${callId}/usage`, CallUsageResponse, usage);
    },
  };
}
