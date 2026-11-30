// Sending email: the sign-in link, the invite, the request of access to the Owners (#303), the credit warnings (#1351)
// and the lifecycle emails (#1414). Resend sends them (`adapters/resend/`, #134); the implementation that only logs is
// in `adapters/log-mailer/`.
// No type of a provider's SDK appears here.

/** What the email is for. It is what logs and counters group by: never the address or the text. */
// #1043: "call_invite_refused", the answer to a calendar invite an agent cannot take.
// #1074: "signup_invite", the operator's invite to create a workspace.
// #1232: "feedback", what a person tells the Agora team from the profile menu.
// #1351: "credit_warning", the share of the cycle's credits a workspace used (ADR-0160).
// #1370: "spend_pause", the Routines paused because credits were spent fast (ADR-0165).
// #1414: the lifecycle emails to a workspace's Owners, one kind each (ADR-0174).
type EmailKind =
  | "sign_in_link"
  | "invite"
  | "access_request"
  | "call_invite_refused"
  | "signup_invite"
  | "feedback"
  | "credit_warning"
  | "spend_pause"
  | "welcome"
  | "first_task_nudge"
  | "invite_nudge"
  | "trial_ending_5_days"
  | "trial_ending_1_day"
  | "trial_ended";

export type Email = {
  kind: EmailKind;
  to: string;
  subject: string;
  /** Plain text. It carries a link with a secret token: it must not reach a log. */
  text: string;
};

export type Mailer = {
  /**
   * `sent` once the provider accepted the email; `not_sent` when there is no provider to send it. Rejects when
   * the provider refused it.
   */
  send(email: Email): Promise<"sent" | "not_sent">;
};
