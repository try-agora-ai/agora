// Sending email: the sign-in link and the invite. The provider is not chosen yet (#10); the implementation that
// only logs is in `adapters/log-mailer/`. No type of a provider's SDK appears here.

/** What the email is for. It is what logs and counters group by: never the address or the text. */
type EmailKind = "sign_in_link" | "invite";

export type Email = {
  kind: EmailKind;
  to: string;
  subject: string;
  /** Plain text. It carries a link with a secret token: it must not reach a log. */
  text: string;
};

export type Mailer = {
  /** Resolves once the provider accepted the email; rejects when it did not. */
  send(email: Email): Promise<void>;
};
