import {
  type CallUsageResponse,
  fromPublicId,
  MeetingGatewayCallParam,
  type MeetingGatewayClaimResponse,
  MeetingGatewayStateBody,
  type MeetingGatewayStateResponse,
  MeetingGatewayUsageBody,
  toPublicId,
} from "@agora/contracts";
import { claimMeeting, type Deps, receiveCallUsage, reportMeetingState } from "@agora/domain";
import { hasBearerToken } from "../http/bearer-token.ts";
import { factory } from "../http/factory.ts";
import { problem } from "../http/problem.ts";
import { validate } from "../http/validate.ts";

const notFound = { status: 404, code: "not_found", title: "Not found" } as const;

/**
 * #1243 (ADR-0144): the meeting gateway, on internal routes with no session: only its own token
 * (`MEETING_GATEWAY_TOKEN`), checked before anything else. Without one configured, or without the gateway or the call
 * media, they answer 404 as if they did not exist.
 */
export const meetingGatewayRoutes = (deps: Deps) =>
  factory
    .createApp()
    .use("*", async (c, next) => {
      const expected = deps.meetingGatewayToken;
      if (expected === undefined || deps.meetingGateway === undefined || deps.callMedia === undefined) {
        return problem(c, notFound);
      }
      if (!hasBearerToken(c.req.header("authorization"), expected)) {
        c.get("logger").warn("meeting gateway refused", { reason: "token" });
        return problem(c, { status: 401, code: "unauthorized", title: "Invalid token" });
      }
      await next();
    })
    .post("/meetings/claim", async (c) => {
      const claimed = await claimMeeting({ ...deps, logger: c.get("logger") });
      if (claimed === null) return c.body(null, 204);
      return c.json({
        callId: toPublicId("call", claimed.callId),
        meetingUrl: claimed.meetingUrl,
        name: claimed.name,
        notice: claimed.notice,
        livekit: { url: claimed.livekit.url, room: claimed.livekit.room, token: claimed.livekit.token },
      } satisfies MeetingGatewayClaimResponse);
    })
    .post(
      "/calls/:callId/state",
      validate("param", MeetingGatewayCallParam),
      validate("json", MeetingGatewayStateBody),
      async (c) => {
        const callId = fromPublicId("call", c.req.valid("param").callId);
        if (callId === undefined) return problem(c, notFound);
        const reported = await reportMeetingState(
          { ...deps, logger: c.get("logger") },
          { callId, state: c.req.valid("json").state },
        );
        if (!reported.ok) return problem(c, notFound);
        return c.json({ leave: reported.value.leave } satisfies MeetingGatewayStateResponse);
      },
    )
    .post(
      "/calls/:callId/usage",
      validate("param", MeetingGatewayCallParam),
      validate("json", MeetingGatewayUsageBody),
      async (c) => {
        const callId = fromPublicId("call", c.req.valid("param").callId);
        if (callId === undefined) return problem(c, notFound);
        // #1339 (ADR-0155): the gateway's minutes in the meeting; `leave` once the call's agents must go.
        const reported = await receiveCallUsage(
          { ...deps, logger: c.get("logger") },
          {
            callId,
            reporter: "gateway",
            windows: c.req.valid("json").windows.map((window) => ({
              source: "meeting" as const,
              participant: { kind: "call" as const },
              windowStart: new Date(window.windowStart),
              ms: window.ms,
            })),
          },
        );
        if (!reported.ok) return problem(c, notFound);
        return c.json({ leave: reported.value.leave } satisfies CallUsageResponse);
      },
    );
