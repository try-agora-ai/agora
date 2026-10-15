import type { Email, Mailer } from "../../ports/mailer.ts";

/** The provider faked: keeps every email it accepted, and fails the next send when told to. */
export class FakeMailer implements Mailer {
  readonly sent: Email[] = [];
  private failure: Error | undefined;

  /** The next send rejects with `error`, as a provider that refused it. */
  failNext(error: Error): this {
    this.failure = error;
    return this;
  }

  async send(email: Email): Promise<"sent"> {
    const failure = this.failure;
    this.failure = undefined;
    if (failure) throw failure;
    this.sent.push(email);
    return "sent";
  }

  /** The link in the last email sent to `to`; fails loudly when there is none. */
  lastLinkTo(to: string): string {
    const email = this.sent.findLast((candidate) => candidate.to === to);
    const link = email?.text.match(/https?:\/\/\S+/)?.[0];
    if (!link) throw new Error(`FakeMailer: no email with a link was sent to ${to}`);
    return link;
  }
}
