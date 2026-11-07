import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { canManagePeople } from "../policy/index.ts";
import { audit } from "./audit.ts";
import { findWorkspace } from "./identity.repo.ts";
import { findInvite, type InviteView, isEmailOfMember, toInviteView, upsertPendingInvite } from "./invite.repo.ts";
import { inviteLink, newInviteToken } from "./invite-token.ts";
import { sendEmail } from "./send-email.ts";

const INVITE_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;

/** When an invite created or renewed at `now` stops working: 7 days later (#10). */
export const inviteExpiry = (now: Date): Date => new Date(now.getTime() + INVITE_LIFETIME_MS);

type InvitePersonError = { code: "forbidden" } | { code: "already_a_member" };

/**
 * `resent`: the email had a pending invite, which was renewed. `emailSent`: the provider accepted the email.
 * `link`: only when the email did not go out, the link for the Owner to share another way; a sent invite keeps it
 * in the email alone.
 */
export type InviteSent = { invite: InviteView; resent: boolean; emailSent: boolean; link: string | null };

/** The link handed back to the Owner: only when the email carrying it was not sent. */
export const linkUnlessSent = (deps: Pick<Deps, "webOrigin">, emailSent: boolean, token: string) =>
  emailSent ? null : inviteLink(deps.webOrigin, token);

type MailDeps = Pick<Deps, "db" | "logger" | "mailer" | "webOrigin">;

/** Emails the invite link to the invited address, saying who invited and to which workspace. */
export async function sendInviteEmail(
  deps: MailDeps,
  auth: AuthContext,
  invite: { id: string; email: string; inviterName: string; token: string },
): Promise<boolean> {
  const workspace = await findWorkspace(deps.db, auth, auth.workspaceId);
  if (!workspace) throw new Error("the acting person's workspace disappeared");
  const sent = await sendEmail(deps, {
    kind: "invite",
    to: invite.email,
    subject: `${invite.inviterName} invited you to ${workspace.name} on Ágora`,
    text: [
      `${invite.inviterName} invited you to join the workspace ${workspace.name} on Ágora.`,
      "",
      `Open this link to join: ${inviteLink(deps.webOrigin, invite.token)}`,
      "",
      "The link works for 7 days. If you did not expect this invite, you can ignore this email.",
    ].join("\n"),
  });
  // The source of the "invites sent" counter.
  if (sent) {
    deps.logger.info("invite email sent", {
      inviteId: toPublicId("invite", invite.id),
      workspaceId: toPublicId("workspace", auth.workspaceId),
    });
  }
  return sent;
}

/**
 * An Owner or a Manager (ADR-0107) invites an email to the workspace as a member. A person already in the workspace is refused; an
 * email with a pending invite (expired or not) gets the same invite renewed, with a new link (ADR-0026). The
 * email goes out after the commit; when the provider fails the invite stays, to be resent.
 */
export async function invitePerson(
  deps: Pick<Deps, "db" | "logger" | "clock" | "mailer" | "webOrigin">,
  auth: AuthContext,
  input: { email: string },
): Promise<Result<InviteSent, InvitePersonError>> {
  if (!canManagePeople(auth)) return err({ code: "forbidden" });
  const email = input.email.trim().toLowerCase();
  const now = deps.clock.now();
  const { token, tokenHash } = newInviteToken();

  const saved = await deps.db.transaction(async (tx) => {
    if (await isEmailOfMember(tx, auth, email)) return undefined;
    const { id, created } = await upsertPendingInvite(tx, auth, {
      email,
      tokenHash,
      expiresAt: inviteExpiry(now),
      now,
    });
    const record = await findInvite(tx, auth, id);
    if (!record) throw new Error("the invite just written is not readable");
    return { record, created };
  });
  if (!saved) return err({ code: "already_a_member" });

  if (saved.created) audit(deps, auth, "invite.created", { inviteId: saved.record.id });
  const emailSent = await sendInviteEmail(deps, auth, { ...saved.record, token });
  return ok({
    invite: toInviteView(saved.record, now),
    resent: !saved.created,
    emailSent,
    link: linkUnlessSent(deps, emailSent, token),
  });
}
