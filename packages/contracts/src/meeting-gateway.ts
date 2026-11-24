import { z } from "zod";
import { UsageMinute } from "./call-bridge.ts";
import { CallId } from "./ids.ts";

// #1243 (ADR-0144): what the meeting gateway and the API say to each other, over the API's internal routes
// (`/internal/meeting-gateway`), with the gateway's own token. The gateway has no database and no key of the media
// server: a free replica asks the API for a meeting to attend, and tells it where it is in that meeting.

/**
 * Response of `POST /internal/meeting-gateway/meetings/claim` (204 when no meeting waits): the meeting to attend, the
 * name to show there, the notice to send in its chat once let in, and a short token for the call's room of the call
 * media, which admits the gateway as `meeting_<call>`. The link is for the browser only, never for a log.
 */
export const MeetingGatewayClaimResponse = z.strictObject({
  callId: CallId,
  meetingUrl: z.url(),
  name: z.string().min(1).max(200),
  notice: z.string().min(1).max(2000),
  livekit: z.strictObject({ url: z.url(), room: z.string().min(1), token: z.string().min(1) }),
});
export type MeetingGatewayClaimResponse = z.infer<typeof MeetingGatewayClaimResponse>;

export const MeetingGatewayCallParam = z.strictObject({ callId: CallId });

/** Where the gateway is in a meeting (ADR-0143): the same states as the `MeetingGateway` port's. */
export const MeetingGatewayState = z.enum(["joining", "lobby", "in_call", "denied", "left", "failed"]);
export type MeetingGatewayState = z.infer<typeof MeetingGatewayState>;

/**
 * Body of `POST /internal/meeting-gateway/calls/:callId/state`: where the gateway is in the call's meeting. Sent on
 * every change and every few seconds while it attends: the API takes a gateway that went quiet as gone.
 */
export const MeetingGatewayStateBody = z.strictObject({ state: MeetingGatewayState });
export type MeetingGatewayStateBody = z.infer<typeof MeetingGatewayStateBody>;

/** Response of the same route: whether the API wants the gateway out of the meeting (the call ended). */
export const MeetingGatewayStateResponse = z.strictObject({ leave: z.boolean() });
export type MeetingGatewayStateResponse = z.infer<typeof MeetingGatewayStateResponse>;

/**
 * #1339 (ADR-0155): body of `POST /internal/meeting-gateway/calls/:callId/usage`: how much of each minute the gateway
 * was in the call's meeting. A minute sent again changes nothing. The answer is a `CallUsageResponse`.
 */
export const MeetingGatewayUsageBody = z.strictObject({
  windows: z
    .array(
      z.strictObject({
        windowStart: UsageMinute,
        ms: z.number().int().min(0).max(60_000),
      }),
    )
    .min(1)
    .max(500),
});
export type MeetingGatewayUsageBody = z.infer<typeof MeetingGatewayUsageBody>;
