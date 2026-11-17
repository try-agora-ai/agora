import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { canCreateWorkspace, type SignUpMode, type SignUpRefusal } from "../policy/index.ts";
import type { Viewer } from "./resolve-viewer.ts";
import { sendEmail } from "./send-email.ts";
import {
  dangerouslyFindEmailOfUser,
  dangerouslyFindSignupInvite,
  dangerouslyInsertWaitlistEntry,
  dangerouslyIsOnWaitlist,
  dangerouslyListSignupInvites,
  dangerouslyListWaitlist,
  dangerouslyRevokeSignupInvite,
  dangerouslyUpsertPendingSignupInvite,
  dangerouslyUseSignupInvite,
  type SignupInviteRecord,
  type WaitlistEntryView,
} from "./signup-invite.repo.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

const normalized = (email: string) => email.trim().toLowerCase();

export type SignupInviteView = Omit<SignupInviteRecord, "status"> & {
  status: "pending" | "expired" | "used" | "revoked";
};

const toView = (record: SignupInviteRecord, now: Date): SignupInviteView => ({
  ...record,
  status: record.status === "pending" && record.expiresAt <= now ? "expired" : record.status,
});

/**
 * #1074 (ADR-0127): the operator lets `email` create a workspace for `days` days. An address with a pending invite has
 * it renewed with the new expiry. The address is emailed where there is a provider; the invite stands either way, for
 * the operator to tell the person another way.
 */
export async function issueSignupInvite(
  deps: Pick<Deps, "db" | "clock" | "logger" | "mailer" | "webOrigin">,
  input: { email: string; days: number },
): Promise<{ invite: SignupInviteView; renewed: boolean; emailSent: boolean }> {
  const now = deps.clock.now();
  const email = normalized(input.email);
  const expiresAt = new Date(now.getTime() + input.days * DAY_MS);
  const { record, created } = await dangerouslyUpsertPendingSignupInvite(deps.db, { email, expiresAt, now });
  const emailSent = await sendEmail(deps, {
    kind: "signup_invite",
    to: email,
    subject: "Your invite to Ágora",
    text: [
      "You are invited to create a workspace on Ágora, where your team and its AI agents work together in Rooms.",
      "",
      `Sign in with this address (${email}) to create it: ${deps.webOrigin}/`,
      "",
      `The invite works until ${expiresAt.toISOString().slice(0, 10)}. If you did not expect it, you can ignore this email.`,
    ].join("\n"),
  });
  deps.logger.info(created ? "signup invite issued" : "signup invite renewed", {
    signupInviteId: toPublicId("signupInvite", record.id),
  });
  return { invite: toView(record, now), renewed: !created, emailSent };
}

/** The operator takes back the pending sign-up invite of `email`; the address can be invited again later. */
export async function revokeSignupInvite(
  deps: Pick<Deps, "db" | "clock" | "logger">,
  input: { email: string },
): Promise<Result<void, { code: "signup_invite_not_found" }>> {
  if (!(await dangerouslyRevokeSignupInvite(deps.db, normalized(input.email), deps.clock.now()))) {
    return err({ code: "signup_invite_not_found" });
  }
  deps.logger.info("signup invite revoked", {});
  return ok(undefined);
}

/** Every sign-up invite, oldest first, for the operator. */
export async function listSignupInvites(deps: Pick<Deps, "db" | "clock">): Promise<SignupInviteView[]> {
  const now = deps.clock.now();
  return (await dangerouslyListSignupInvites(deps.db)).map((record) => toView(record, now));
}

/** What the web shows a signed-in person without a workspace: whether they create one, or why not. */
export type SignUpState = { status: "allowed" | SignUpRefusal["code"]; waitlisted: boolean };

export async function signUpStateOf(
  deps: Pick<Deps, "db" | "clock" | "signUp">,
  viewer: Pick<Viewer, "user">,
): Promise<SignUpState> {
  const invite =
    deps.signUp === "open" ? undefined : await dangerouslyFindSignupInvite(deps.db, normalized(viewer.user.email));
  const refusal = canCreateWorkspace({
    signUp: deps.signUp,
    invite,
    emailVerified: viewer.user.emailVerified,
    now: deps.clock.now(),
  });
  return { status: refusal?.code ?? "allowed", waitlisted: await dangerouslyIsOnWaitlist(deps.db, viewer.user.id) };
}

/**
 * Inside the transaction that creates the workspace: whether `userId` may create it and, when it took a sign-up
 * invite, that invite marked used. The invite is locked first, so two creations at once use it once. The address is
 * the one the login library keeps, read here rather than taken from the caller.
 */
export async function takeSignUp(
  tx: Tx,
  signUp: SignUpMode,
  userId: string,
  now: Date,
): Promise<Result<{ signupInviteId: string | null }, SignUpRefusal>> {
  if (signUp === "open") return ok({ signupInviteId: null });
  const person = await dangerouslyFindEmailOfUser(tx, userId);
  if (!person) throw new Error("the person creating a workspace disappeared");
  const invite = await dangerouslyFindSignupInvite(tx, normalized(person.email), { lock: true });
  const refusal = canCreateWorkspace({ signUp, invite, emailVerified: person.emailVerified, now });
  if (refusal) return err(refusal);
  if (!invite) throw new Error("canCreateWorkspace allowed a sign-up by invitation without an invite");
  await dangerouslyUseSignupInvite(tx, invite.id, userId, now);
  return ok({ signupInviteId: invite.id });
}

/**
 * #1074: a signed-in person without a workspace or a sign-up invite asks for one. The request is kept once for the
 * operator; asking again changes nothing. The line is the source of the "waitlist requests" counter, without the person.
 */
export async function joinWaitlist(
  deps: Pick<Deps, "db" | "clock" | "logger">,
  viewer: Pick<Viewer, "user" | "auth">,
): Promise<Result<{ alreadyWaiting: boolean }, { code: "already_in_workspace" }>> {
  if (viewer.auth) return err({ code: "already_in_workspace" });
  const added = await dangerouslyInsertWaitlistEntry(deps.db, viewer.user.id, deps.clock.now());
  if (added) deps.logger.info("waitlist joined", {});
  return ok({ alreadyWaiting: !added });
}

/** Who asked for a sign-up invite, oldest first, for the operator. */
export async function listWaitlist(deps: Pick<Deps, "db">): Promise<WaitlistEntryView[]> {
  return dangerouslyListWaitlist(deps.db);
}
