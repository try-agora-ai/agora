import { type Deps, receiveCallMediaEvent } from "@agora/domain";
import { bodyLimit } from "hono/body-limit";
import { factory } from "../http/factory.ts";
import { problem } from "../http/problem.ts";

/**
 * #1214 (ADR-0138): the webhooks of the call media (LiveKit): no session, only its signature (a token of our own API
 * key with the body's hash), checked on the exact body before anything is read. Answered 204 for whatever is ours or
 * not, so the media server does not retry what changes nothing.
 */
export const callMediaWebhookRoutes = (deps: Deps) =>
  factory.createApp().post(
    "/webhooks",
    // Public and without a session: a body larger than any real one is refused before it is read.
    bodyLimit({
      maxSize: 64 * 1024,
      onError: (c) => problem(c, { status: 413, code: "bad_request", title: "Body too large" }),
    }),
    async (c) => {
      const media = deps.callMedia;
      if (media === undefined) return problem(c, { status: 404, code: "not_found", title: "Not found" });
      const event = await media.readWebhook(await c.req.text(), {
        authorization: c.req.header("authorization") ?? null,
      });
      if (event === null) {
        c.get("logger").warn("call media webhook refused", { reason: "signature" });
        return problem(c, { status: 401, code: "unauthorized", title: "Invalid signature" });
      }
      await receiveCallMediaEvent({ ...deps, logger: c.get("logger") }, event);
      return c.body(null, 204);
    },
  );
