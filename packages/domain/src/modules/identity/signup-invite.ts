import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { Db } from "../../platform/db/create-db.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { canCreateWorkspace, type SignUpMode, type SignUpRefusal } from "../policy/index.ts";
import type { Viewer } from "./resolve-viewer.ts";
import { sendEmail } from "./send-email.ts";
import {
  dangerouslyClaimTrial,
  dangerouslyCountTrialClaimsSince,
  dangerouslyHasTrialClaim,
  dangerouslyListPendingInvitesFor,
  dangerouslyLockTrialBudget,
  type PendingInviteFor,
} from "./sign-up-entry.repo.ts";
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
import { trialIdentityOf } from "./trial-identity.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

const normalized = (email: string) => email.trim().toLowerCase();

type SignupInviteView = Omit<SignupInviteRecord, "status"> & {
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

/**
 * What the web shows a signed-in person without a workspace: whether they create one, or why not, and the workspaces
 * whose members invited their address (#1413), which they join instead.
 */
type SignUpState = { status: "allowed" | SignUpRefusal["code"]; waitlisted: boolean; invitedTo: PendingInviteFor[] };

export async function signUpStateOf(
  deps: Pick<Deps, "db" | "clock" | "signUp">,
  viewer: Pick<Viewer, "user">,
): Promise<SignUpState> {
  const [{ refusal, invitedTo }, waitlisted] = await Promise.all([
    signUpFactsOf(deps.db, deps.signUp, viewer.user, deps.clock.now()),
    dangerouslyIsOnWaitlist(deps.db, viewer.user.id),
  ]);
  return { status: refusal?.code ?? "allowed", waitlisted, invitedTo };
}

/**
 * #1413 (ADR-0173): why `userId` may not create a workspace from the web, read before the creation spends anything of
 * open sign-up's daily budget; the creation decides again under its locks (`takeSignUp`).
 */
export async function signUpRefusalOf(
  deps: Pick<Deps, "db" | "clock" | "signUp">,
  userId: string,
): Promise<SignUpRefusal | undefined> {
  const person = await dangerouslyFindEmailOfUser(deps.db, userId);
  if (!person) throw new Error("the person creating a workspace disappeared");
  return (await signUpFactsOf(deps.db, deps.signUp, person, deps.clock.now())).refusal;
}

/**
 * The facts of a person's sign-up and the decision on them. #1413 (review): the workspaces that invited the address
 * are read only once the provider confirmed it, so an address that could be someone else's learns none of them.
 */
async function signUpFactsOf(
  db: Db | Tx,
  signUp: SignUpMode,
  person: { email: string; emailVerified: boolean },
  now: Date,
  options: { lock?: boolean } = {},
) {
  const email = normalized(person.email);
  // One after the other: inside a transaction they share one connection, which takes one query at a time.
  const invite = signUp === "open" ? undefined : await dangerouslyFindSignupInvite(db, email, options);
  const invitedTo = person.emailVerified ? await dangerouslyListPendingInvitesFor(db, email, now) : [];
  const trialUsed = await dangerouslyHasTrialClaim(db, trialIdentityOf(email));
  const refusal = canCreateWorkspace({
    signUp,
    invite,
    emailVerified: person.emailVerified,
    memberInvitePending: invitedTo.length > 0,
    trialUsed,
    now,
  });
  return { email, invite, invitedTo, refusal };
}

/**
 * How the web's creation is gated: the sign-up mode and, with open sign-up, how many Trials all addresses together
 * take a day (ADR-0173).
 */
export type SignUpGate = { mode: SignUpMode; trialsPerDay: number };

type BudgetExhausted = { code: "signup_budget_exhausted" };

/**
 * Inside the transaction that creates the workspace: whether `userId` may create it and, when it took a sign-up
 * invite, that invite marked used. The invite is locked first, so two creations at once use it once. The address is
 * the one the login library keeps, read here rather than taken from the caller. #1413 (ADR-0173): the address takes
 * its one Trial here too; the unique `trial_claim` refuses a second one, under concurrency too. With open sign-up the
 * daily budget counts the Trials given, under a lock all creations share, so an attempt refused, or one that loses the
 * race for its mailbox, spends none of it.
 */
export async function takeSignUp(
  tx: Tx,
  gate: SignUpGate,
  userId: string,
  now: Date,
): Promise<Result<{ signupInviteId: string | null }, SignUpRefusal | BudgetExhausted>> {
  const person = await dangerouslyFindEmailOfUser(tx, userId);
  if (!person) throw new Error("the person creating a workspace disappeared");
  const { email, invite, refusal } = await signUpFactsOf(tx, gate.mode, person, now, { lock: true });
  if (refusal) return err(refusal);
  if (gate.mode === "open") {
    await dangerouslyLockTrialBudget(tx);
    const given = await dangerouslyCountTrialClaimsSince(tx, new Date(now.getTime() - DAY_MS));
    if (given >= gate.trialsPerDay) return err({ code: "signup_budget_exhausted" });
  }
  if (!(await dangerouslyClaimTrial(tx, { email: trialIdentityOf(email), userId, now }))) {
    return err({ code: "trial_already_used" });
  }
  if (gate.mode === "open") return ok({ signupInviteId: null });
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
