import { toPublicId } from "@agora/contracts";
import { type Deps, errorFields, receiveMeetingBotEvent } from "@agora/domain";
import { bodyLimit } from "hono/body-limit";
import { factory } from "../http/factory.ts";
import { problem } from "../http/problem.ts";

/**
 * #1043: the webhooks of the meeting bot (Attendee): no session, only its signature, checked on the exact body before
 * anything is read. A line written to the Room goes to the call's workflow with its seq; the text never leaves the
 * Postgres. Answered 200 for whatever is ours or not, so the meeting bot does not retry what changes nothing.
 */
export const meetingBotWebhookRoutes = (deps: Deps) =>
  factory.createApp().post(
    "/webhooks",
    // Public and without a session: a body larger than any real one is refused before it is read.
    bodyLimit({
      maxSize: 256 * 1024,
      onError: (c) => problem(c, { status: 413, code: "bad_request", title: "Body too large" }),
    }),
    async (c) => {
      const meetingBot = deps.calls?.meetingBot;
      if (meetingBot === undefined) return problem(c, { status: 404, code: "not_found", title: "Not found" });
      const raw = await c.req.text();
      const event = meetingBot.readWebhook(raw, { signature: c.req.header("x-webhook-signature") ?? null });
      if (event === null) {
        c.get("logger").warn("meeting bot webhook refused", { reason: "signature" });
        return problem(c, { status: 401, code: "unauthorized", title: "Invalid signature" });
      }
      const line = await receiveMeetingBotEvent({ ...deps, logger: c.get("logger") }, event);
      if (line !== null) {
        try {
          await deps.calls?.sessions?.tellLine(line);
        } catch (error) {
          c.get("logger").warn("call line not told", {
            callId: toPublicId("call", line.callId),
            ...errorFields(error),
          });
        }
      }
      return c.body(null, 204);
    },
  );
