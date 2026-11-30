import { expect, it } from "vitest";
import { canCreateWorkspace, type SignUpInviteState, type SignUpMode } from "./can-create-workspace.ts";

const now = new Date("2026-11-17T12:00:00Z");
const later = new Date("2026-11-18T12:00:00Z");

// fails if: a person creates a workspace without a valid sign-up invite while sign-up is by invitation, or is refused
// with one, or with sign-up open (#1074)
it.each<{
  name: string;
  signUp: SignUpMode;
  invite: SignUpInviteState | undefined;
  emailVerified: boolean;
  expected: ReturnType<typeof canCreateWorkspace>;
}>([
  { name: "open sign-up, no invite", signUp: "open", invite: undefined, emailVerified: true, expected: undefined },
  {
    name: "by invitation, no invite",
    signUp: "invite",
    invite: undefined,
    emailVerified: true,
    expected: { code: "signup_invite_required" },
  },
  {
    name: "by invitation, a pending invite",
    signUp: "invite",
    invite: { status: "pending", expiresAt: later },
    emailVerified: true,
    expected: undefined,
  },
  {
    name: "by invitation, a pending invite for an address the provider did not confirm",
    signUp: "invite",
    invite: { status: "pending", expiresAt: later },
    emailVerified: false,
    expected: { code: "email_unverified" },
  },
  {
    name: "by invitation, an invite that expires now",
    signUp: "invite",
    invite: { status: "pending", expiresAt: now },
    emailVerified: true,
    expected: { code: "signup_invite_expired" },
  },
  {
    name: "by invitation, a revoked invite",
    signUp: "invite",
    invite: { status: "revoked", expiresAt: later },
    emailVerified: true,
    expected: { code: "signup_invite_revoked" },
  },
  {
    name: "by invitation, an invite already used",
    signUp: "invite",
    invite: { status: "used", expiresAt: later },
    emailVerified: true,
    expected: { code: "signup_invite_required" },
  },
])("$name", ({ signUp, invite, emailVerified, expected }) => {
  expect(
    canCreateWorkspace({ signUp, invite, emailVerified, memberInvitePending: false, trialUsed: false, now }),
  ).toEqual(expected);
});

// fails if: open sign-up creates a workspace for an unconfirmed address, beside a member's pending invite, or a second
// Trial for the same address; or refuses a person who has none of these (#1413, ADR-0173)
it.each<{
  name: string;
  signUp: SignUpMode;
  invite: SignUpInviteState | undefined;
  emailVerified: boolean;
  memberInvitePending: boolean;
  trialUsed: boolean;
  expected: ReturnType<typeof canCreateWorkspace>;
}>([
  {
    name: "open sign-up, an address the provider did not confirm",
    signUp: "open",
    invite: undefined,
    emailVerified: false,
    memberInvitePending: false,
    trialUsed: false,
    expected: { code: "email_unverified" },
  },
  {
    name: "open sign-up, a member's pending invite to another workspace",
    signUp: "open",
    invite: undefined,
    emailVerified: true,
    memberInvitePending: true,
    trialUsed: false,
    expected: { code: "workspace_invite_pending" },
  },
  {
    name: "open sign-up, the address already had a Trial",
    signUp: "open",
    invite: undefined,
    emailVerified: true,
    memberInvitePending: false,
    trialUsed: true,
    expected: { code: "trial_already_used" },
  },
  {
    name: "open sign-up, unconfirmed and already had a Trial: confirming comes first",
    signUp: "open",
    invite: undefined,
    emailVerified: false,
    memberInvitePending: true,
    trialUsed: true,
    expected: { code: "email_unverified" },
  },
  {
    name: "by invitation, a pending sign-up invite and a member's pending invite",
    signUp: "invite",
    invite: { status: "pending", expiresAt: later },
    emailVerified: true,
    memberInvitePending: true,
    trialUsed: false,
    expected: { code: "workspace_invite_pending" },
  },
  {
    name: "by invitation, a pending sign-up invite for an address that already had a Trial",
    signUp: "invite",
    invite: { status: "pending", expiresAt: later },
    emailVerified: true,
    memberInvitePending: false,
    trialUsed: true,
    expected: { code: "trial_already_used" },
  },
])("$name", ({ signUp, invite, emailVerified, memberInvitePending, trialUsed, expected }) => {
  expect(canCreateWorkspace({ signUp, invite, emailVerified, memberInvitePending, trialUsed, now })).toEqual(expected);
});
