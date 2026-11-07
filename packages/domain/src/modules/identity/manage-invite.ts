import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { canManagePeople } from "../policy/index.ts";
import { audit } from "./audit.ts";
import { findInvite, renewPendingInvite, revokePendingInvite, toInviteView } from "./invite.repo.ts";
import { type InviteSent, inviteExpiry, linkUnlessSent, sendInviteEmail } from "./invite-person.ts";
import { newInviteToken } from "./invite-token.ts";

type ManageInviteError = { code: "forbidden" } | { code: "invite_not_found" } | { code: "invite_not_pending" };

/** Why a change to an invite matched nothing: it is not in the workspace, or it was already answered. */
async function whyNotPending(deps: Pick<Deps, "db">, auth: AuthContext, inviteId: string) {
  return (await findInvite(deps.db, auth, inviteId))
    ? err({ code: "invite_not_pending" as const })
    : err({ code: "invite_not_found" as const });
}

/**
 * An Owner or a Manager resends a pending invite, expired or not: 7 more days and a new link; the old link stops working,
 * since only the token's hash is kept (ADR-0026).
 */
export async function resendInvite(
  deps: Pick<Deps, "db" | "logger" | "clock" | "mailer" | "webOrigin">,
  auth: AuthContext,
  input: { inviteId: string },
): Promise<Result<Omit<InviteSent, "resent">, ManageInviteError>> {
  if (!canManagePeople(auth)) return err({ code: "forbidden" });
  const now = deps.clock.now();
  const { token, tokenHash } = newInviteToken();
  const renewed = await renewPendingInvite(deps.db, auth, input.inviteId, { tokenHash, expiresAt: inviteExpiry(now) });
  if (!renewed) return whyNotPending(deps, auth, input.inviteId);
  const record = await findInvite(deps.db, auth, input.inviteId);
  if (!record) throw new Error("the invite just renewed is not readable");
  const emailSent = await sendInviteEmail(deps, auth, { ...record, token });
  return ok({ invite: toInviteView(record, now), emailSent, link: linkUnlessSent(deps, emailSent, token) });
}

/** An Owner or a Manager revokes a pending invite: its link stops working. */
export async function revokeInvite(
  deps: Pick<Deps, "db" | "logger" | "clock">,
  auth: AuthContext,
  input: { inviteId: string },
): Promise<Result<null, ManageInviteError>> {
  if (!canManagePeople(auth)) return err({ code: "forbidden" });
  if (!(await revokePendingInvite(deps.db, auth, input.inviteId))) return whyNotPending(deps, auth, input.inviteId);
  audit(deps, auth, "invite.revoked", { inviteId: input.inviteId });
  return ok(null);
}
