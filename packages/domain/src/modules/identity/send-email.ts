import type { Deps } from "../../deps.ts";
import { errorFields } from "../../platform/logger.ts";
import type { Email } from "../../ports/mailer.ts";

/**
 * Sends through the provider and says whether it accepted; with no provider, nothing was sent. The lines are the
 * sources of the "emails sent" counter, by kind, and of the "email send failed" one, by kind and by the reason in
 * the error's code; the address, the text and the token stay out of them (ADR-0014).
 */
export async function sendEmail(deps: Pick<Deps, "mailer" | "logger">, email: Email): Promise<boolean> {
  try {
    const sent = (await deps.mailer.send(email)) === "sent";
    if (sent) deps.logger.info("email sent", { kind: email.kind });
    return sent;
  } catch (error) {
    deps.logger.error("email send failed", { kind: email.kind, ...errorFields(error) });
    return false;
  }
}
