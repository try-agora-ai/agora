import { type FeedbackBody, type FeedbackKind, toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { sendEmail } from "./send-email.ts";

/**
 * #1232: how many feedbacks a person sends in an hour, at most. Every attempt counts, a failed one too, so a loop of
 * clicks cannot flood the team's inbox.
 */
const PER_HOUR = 5;

/** The longest browser description the email carries: the User-Agent header is the client's to fill. */
const BROWSER_MAX_LENGTH = 300;

const KIND_LABELS: Record<FeedbackKind, string> = { problem: "Problem", idea: "Idea", other: "Other" };

export type SendFeedbackError =
  | { code: "not_found" }
  | { code: "rate_limited"; retryAfterSeconds: number }
  | { code: "feedback_not_sent" };

type Sender = { userId: string; workspaceId: string | null };

/**
 * Emails the person's feedback to the team's address (`deps.feedbackEmailTo`). The email carries the text, its kind,
 * the public ids of the person and the workspace, the screen, the browser and the web's version: never a Room's
 * content or name, nor anyone's address. Without the address, `not_found`, as if the route did not exist.
 */
export async function sendFeedback(
  deps: Pick<Deps, "redis" | "mailer" | "logger" | "feedbackEmailTo">,
  sender: Sender,
  feedback: FeedbackBody & { browser: string },
): Promise<Result<null, SendFeedbackError>> {
  const to = deps.feedbackEmailTo;
  if (to === undefined) return err({ code: "not_found" });

  // By person, not by workspace: a person without one may send feedback too.
  const hits = await deps.redis.countInWindow(`feedback-limit:${sender.userId}`, 3600);
  if (hits.count > PER_HOUR) return err({ code: "rate_limited", retryAfterSeconds: hits.secondsLeft });

  const userId = toPublicId("user", sender.userId);
  const workspaceId = sender.workspaceId === null ? "none" : toPublicId("workspace", sender.workspaceId);
  const kind = KIND_LABELS[feedback.kind];
  const sent = await sendEmail(deps, {
    kind: "feedback",
    to,
    subject: `[Agora feedback] ${kind} from ${userId}`,
    text: [
      `Kind: ${kind}`,
      `Person: ${userId}`,
      `Workspace: ${workspaceId}`,
      `Screen: ${feedback.screen}`,
      `Browser: ${feedback.browser.slice(0, BROWSER_MAX_LENGTH) || "unknown"}`,
      `Version: ${feedback.appVersion}`,
      "",
      feedback.text,
    ].join("\n"),
  });
  return sent ? ok(null) : err({ code: "feedback_not_sent" });
}
