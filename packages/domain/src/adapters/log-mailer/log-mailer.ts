import type { Logger } from "../../platform/logger.ts";
import type { Mailer } from "../../ports/mailer.ts";

/**
 * Development and the tests, with no Resend key (#134): nothing is sent, and the caller is told so. The line says only
 * what kind of email it was; the address, the text and the token in it stay out (ADR-0014).
 */
export function createLogMailer(logger: Logger): Mailer {
  return {
    async send(email) {
      logger.warn("email not sent: no provider configured", { kind: email.kind });
      return "not_sent";
    },
  };
}
