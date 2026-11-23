import { type FeedbackAvailableResponse, FeedbackBody } from "@agora/contracts";
import { type Deps, type SendFeedbackError, sendFeedback } from "@agora/domain";
import { recordFeedbackSent } from "@agora/telemetry";
import { factory } from "../http/factory.ts";
import { requireSession } from "../http/middlewares/session.ts";
import { type ProblemInput, problem } from "../http/problem.ts";
import { validate } from "../http/validate.ts";
import { assertNever } from "./rooms.problems.ts";

const NOT_FOUND = { status: 404, code: "not_found", title: "Not found" } as const;

function feedbackProblem(error: SendFeedbackError): ProblemInput<404 | 429 | 503> {
  switch (error.code) {
    case "not_found":
      return NOT_FOUND;
    case "rate_limited":
      return {
        status: 429,
        code: "rate_limited",
        title: "Too much feedback",
        detail: "You sent a lot of feedback in the last hour. Wait a little before sending more.",
      };
    case "feedback_not_sent":
      return {
        status: 503,
        code: "feedback_not_sent",
        title: "Feedback not sent",
        detail: "Your feedback couldn't be sent. Try again in a moment.",
      };
    default:
      return assertNever(error);
  }
}

/**
 * #1232: "Send feedback" in the profile menu. Without the team's address configured, both routes answer 404 to a
 * person signed in, as routes that do not exist. The text never reaches a log or a metric (ADR-0014).
 */
export const feedbackRoutes = (deps: Deps) =>
  factory
    .createApp()
    .use(requireSession(deps))
    .use(async (c, next) => {
      if (deps.feedbackEmailTo === undefined) return problem(c, NOT_FOUND);
      await next();
    })
    // "" and "/" route the same under "/feedback"; "" leaves no equivalent mutant (as me.routes.ts).
    .get("", (c) => c.json({ available: true } satisfies FeedbackAvailableResponse, 200))
    .post("", validate("json", FeedbackBody), async (c) => {
      const viewer = c.get("viewer");
      const body = c.req.valid("json");
      const result = await sendFeedback(
        { ...deps, logger: c.get("logger") },
        { userId: viewer.user.id, workspaceId: viewer.auth?.workspaceId ?? null },
        { ...body, browser: c.req.header("user-agent") ?? "" },
      );
      if (!result.ok) {
        if (result.error.code === "rate_limited") c.header("retry-after", String(result.error.retryAfterSeconds));
        return problem(c, feedbackProblem(result.error));
      }
      recordFeedbackSent(body.kind);
      return c.body(null, 204);
    });
