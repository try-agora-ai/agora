import type { Deps } from "../../deps.ts";
import { errorFields } from "../../platform/logger.ts";
import type { Email } from "../../ports/mailer.ts";

/**
 * Sends through the provider and says what came of it: `sent` once it accepted, `not_sent` with no provider, `failed`
 * when it refused. The lines are the sources of the "emails sent" counter, by kind, and of the "email send failed" one,
 * by kind and by the reason in the error's code; the address, the text and the token stay out of them (ADR-0014).
 */
export async function sendEmailWithOutcome(
  deps: Pick<Deps, "mailer" | "logger">,
  email: Email,
): Promise<"sent" | "not_sent" | "failed"> {
  try {
    const outcome = await deps.mailer.send(email);
    if (outcome === "sent") deps.logger.info("email sent", { kind: email.kind });
    return outcome;
  } catch (error) {
    deps.logger.error("email send failed", { kind: email.kind, ...errorFields(error) });
    return "failed";
  }
}

/** Sends through the provider and says whether it accepted; with no provider, or a refusal, nothing was sent. */
export async function sendEmail(deps: Pick<Deps, "mailer" | "logger">, email: Email): Promise<boolean> {
  return (await sendEmailWithOutcome(deps, email)) === "sent";
}
