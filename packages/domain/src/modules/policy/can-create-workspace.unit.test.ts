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
  { name: "open sign-up, no invite", signUp: "open", invite: undefined, emailVerified: false, expected: undefined },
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
  expect(canCreateWorkspace({ signUp, invite, emailVerified, now })).toEqual(expected);
});
