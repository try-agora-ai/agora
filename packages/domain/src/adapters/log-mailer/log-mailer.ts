import type { Logger } from "../../platform/logger.ts";
import type { Mailer } from "../../ports/mailer.ts";

/**
 * Development and tests, until a provider is chosen: nothing is sent. The line says only what kind of email it
 * was; the address, the text and the token in it stay out (ADR-0014).
 */
export function createLogMailer(logger: Logger): Mailer {
  return {
    async send(email) {
      logger.info("email not sent: no provider configured", { kind: email.kind });
    },
  };
}
