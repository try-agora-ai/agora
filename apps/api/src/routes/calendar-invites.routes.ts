import { createHmac, timingSafeEqual } from "node:crypto";
import { type Deps, receiveCalendarInvite } from "@agora/domain";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { factory } from "../http/factory.ts";
import { problem } from "../http/problem.ts";

/** What the email worker sends: the recipients, the sender, and the invite's iCalendar text. */
const InviteEmail = z.object({
  to: z.array(z.string().max(320)).min(1).max(50),
  from: z.string().max(320).nullable(),
  ics: z.string().min(1).max(500_000),
});

/** An invite signed more than this long ago is refused: a captured request cannot be sent again later. */
const MAX_AGE_MS = 5 * 60_000;

/**
 * `hex(HMAC-SHA256(secret, "<timestamp>.<body>"))`, the timestamp in ms, as `infra/cloudflare/calendar-invites` signs.
 * The local script `scripts/calls-invite.mjs` signs the same way.
 */
function signCalendarInvite(secret: string, timestamp: string, body: string): string {
  return createHmac("sha256", secret).update(`${timestamp}.${body}`, "utf8").digest("hex");
}

/**
 * #1043 (F8): calendar invites to the agents, delivered by the email worker of the invite domain. No session: only the
 * signature on the exact body, checked before anything is read. The invite's text never reaches a log.
 */
export const calendarInviteRoutes = (deps: Deps) =>
  factory.createApp().post(
    "/invites",
    // Public and without a session: a body larger than any real one is refused before it is read.
    bodyLimit({
      maxSize: 600 * 1024,
      onError: (c) => problem(c, { status: 413, code: "bad_request", title: "Body too large" }),
    }),
    async (c) => {
      const settings = deps.calls?.calendarInvites;
      // #1214 (ADR-0138): without the call media there are no calls, so an invite has none to start either.
      if (settings === undefined || deps.callMedia === undefined) {
        return problem(c, { status: 404, code: "not_found", title: "Not found" });
      }
      const raw = await c.req.text();
      const timestamp = c.req.header("x-agora-timestamp") ?? "";
      const given = Buffer.from(c.req.header("x-agora-signature") ?? "");
      const expected = Buffer.from(signCalendarInvite(settings.secret, timestamp, raw));
      const fresh = Math.abs(Date.now() - Number(timestamp)) <= MAX_AGE_MS;
      if (!fresh || given.length !== expected.length || !timingSafeEqual(given, expected)) {
        c.get("logger").warn("calendar invite refused", { reason: "signature" });
        return problem(c, { status: 401, code: "unauthorized", title: "Invalid signature" });
      }
      let body: unknown;
      try {
        body = JSON.parse(raw);
      } catch {
        return problem(c, { status: 400, code: "bad_request", title: "Invalid invite" });
      }
      const parsed = InviteEmail.safeParse(body);
      if (!parsed.success) return problem(c, { status: 400, code: "bad_request", title: "Invalid invite" });
      const outcome = await receiveCalendarInvite(
        { ...deps, logger: c.get("logger") },
        { ...parsed.data, domain: settings.domain },
      );
      return c.json({ status: outcome.status, ...("reason" in outcome ? { reason: outcome.reason } : {}) }, 200);
    },
  );
