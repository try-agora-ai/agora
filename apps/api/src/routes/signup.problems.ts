import type { SignUpState } from "@agora/contracts";

type Refusal = Exclude<SignUpState["status"], "allowed">;

/** #1074 (ADR-0127): what a person refused a workspace by sign-up reads; the web shows the same words on its screen. */
const TEXTS: Record<Refusal, { title: string; detail: string }> = {
  signup_invite_required: {
    title: "Agora is invite-only for now",
    detail: "Creating a workspace takes an invite. Join the waitlist and we will email you when yours is ready.",
  },
  signup_invite_expired: {
    title: "Your invite has expired",
    detail: "The invite for this address is no longer valid. Join the waitlist to ask for a new one.",
  },
  signup_invite_revoked: {
    title: "Your invite was withdrawn",
    detail: "The invite for this address was withdrawn. Join the waitlist to ask for a new one.",
  },
  email_unverified: {
    title: "Confirm your email address",
    detail: "Sign in with a sign-in link sent to this address to confirm it, then create your workspace.",
  },
  workspace_invite_pending: {
    title: "You were invited to a workspace",
    detail: "Someone invited this address to their workspace. Join it instead of creating another.",
  },
  trial_already_used: {
    title: "This address already had a free trial",
    detail: "Each email address gets one free trial. Ask a teammate to invite you to their workspace.",
  },
};

export const signUpRefusal = (code: Refusal) => ({ code, ...TEXTS[code] });
