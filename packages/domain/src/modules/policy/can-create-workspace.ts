/** #1074: who may create a workspace. `invite`, the launch's: only who holds a sign-up invite; `open`: anyone. */
export type SignUpMode = "invite" | "open";

/** The sign-up invite of the person's address, as stored: `expired` is derived from `expiresAt`, as an invite's. */
export type SignUpInviteState = { status: "pending" | "used" | "revoked"; expiresAt: Date };

export type SignUpRefusal =
  | { code: "signup_invite_required" }
  | { code: "signup_invite_expired" }
  | { code: "signup_invite_revoked" }
  | { code: "email_unverified" };

/**
 * Whether the person creates a workspace (#1074), or why not. With sign-up by invitation it takes a pending sign-up
 * invite of their address, not expired, and an address the provider confirmed: an unconfirmed one could be someone
 * else's (ADR-0026). A used invite counts as none: it served once. Joining a workspace by a member's invite is not
 * decided here.
 */
export function canCreateWorkspace(input: {
  signUp: SignUpMode;
  invite: SignUpInviteState | undefined;
  emailVerified: boolean;
  now: Date;
}): SignUpRefusal | undefined {
  if (input.signUp === "open") return undefined;
  const { invite } = input;
  if (!invite || invite.status === "used") return { code: "signup_invite_required" };
  if (invite.status === "revoked") return { code: "signup_invite_revoked" };
  if (invite.expiresAt <= input.now) return { code: "signup_invite_expired" };
  if (!input.emailVerified) return { code: "email_unverified" };
  return undefined;
}
