import type { Deps } from "../../deps.ts";
import { errorFields } from "../../platform/logger.ts";
import type { Email } from "../../ports/mailer.ts";

/**
 * Sends through the provider and says whether it accepted; with no provider, nothing was sent. A refusal is the
 * source of the "email send failed" counter, by kind; the address, the text and the token stay out of the line
 * (ADR-0014).
 */
export async function sendEmail(deps: Pick<Deps, "mailer" | "logger">, email: Email): Promise<boolean> {
  try {
    return (await deps.mailer.send(email)) === "sent";
  } catch (error) {
    deps.logger.error("email send failed", { kind: email.kind, ...errorFields(error) });
    return false;
  }
}
