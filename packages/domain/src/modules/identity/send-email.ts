import type { Deps } from "../../deps.ts";
import { errorFields } from "../../platform/logger.ts";
import type { Email } from "../../ports/mailer.ts";

/**
 * Sends through the provider and says whether it accepted. A refusal is the source of the "email send failed"
 * counter, by kind; the address, the text and the token stay out of the line (ADR-0014).
 */
export async function sendEmail(deps: Pick<Deps, "mailer" | "logger">, email: Email): Promise<boolean> {
  try {
    await deps.mailer.send(email);
    return true;
  } catch (error) {
    deps.logger.error("email send failed", { kind: email.kind, ...errorFields(error) });
    return false;
  }
}
