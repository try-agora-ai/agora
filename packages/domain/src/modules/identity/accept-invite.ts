import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { audit } from "./audit.ts";
import type { WorkspaceView } from "./identity.repo.ts";
import { nameUnnamedUser } from "./identity.repo.ts";
import {
  dangerouslyFindInviteByTokenHash,
  dangerouslyJoinThroughInvite,
  type InviteByToken,
  isExpired,
  isSecondWorkspaceRefusal,
} from "./invite.repo.ts";
import { hashInviteToken } from "./invite-token.ts";
import { holdWorkspace } from "./member.repo.ts";
import type { Viewer } from "./resolve-viewer.ts";

export type InviteRefusal =
  | { code: "invite_not_found" }
  | { code: "invite_email_mismatch" }
  | { code: "invite_accepted" }
  | { code: "invite_revoked" }
  | { code: "invite_expired" }
  | { code: "email_unverified" }
  | { code: "already_in_workspace" }
  | { code: "name_required" };

/** What the acceptance screen shows before "Join workspace". `nameRequired`: it asks the person's name first. */
export type InviteFacts = { workspaceName: string; inviterName: string; nameRequired: boolean };

/** #1080: the account has no name when its sign-in gave none (the email link); it is asked, never invented. */
const isUnnamed = (viewer: Viewer) => viewer.user.name.trim() === "";

/**
 * Why the signed-in person cannot use the invite, or `undefined` when they can. The address is checked before
 * the state, so that a person holding someone else's link learns nothing about it.
 */
function refusalFor(found: InviteByToken | undefined, viewer: Viewer, now: Date): InviteRefusal | undefined {
  if (!found) return { code: "invite_not_found" };
  if (found.email !== viewer.user.email.toLowerCase()) return { code: "invite_email_mismatch" };
  if (found.status === "accepted") return { code: "invite_accepted" };
  if (found.status === "revoked") return { code: "invite_revoked" };
  if (isExpired(found, now)) return { code: "invite_expired" };
  // An address the provider did not confirm could be someone else's (ADR-0026); the email link confirms it.
  if (!viewer.user.emailVerified) return { code: "email_unverified" };
  // #9: a person belongs to one workspace.
  if (viewer.auth) return { code: "already_in_workspace" };
  return undefined;
}

/** The invite behind a link, for the screen with "Join workspace". Reading it changes nothing. */
export async function viewInvite(
  deps: Pick<Deps, "db" | "clock">,
  viewer: Viewer,
  token: string,
): Promise<Result<InviteFacts, InviteRefusal>> {
  const found = await dangerouslyFindInviteByTokenHash(deps.db, hashInviteToken(token));
  const refusal = refusalFor(found, viewer, deps.clock.now());
  if (refusal || !found) return err(refusal ?? { code: "invite_not_found" });
  return ok({ workspaceName: found.workspaceName, inviterName: found.inviterName, nameRequired: isUnnamed(viewer) });
}

/**
 * "Join workspace": the invited person, signed in with the invited and confirmed address, joins as a member and
 * the invite becomes accepted, in one transaction that locks the invite, so it is used once. In that transaction
 * `enterRooms` (the rooms module, which depends on this one) puts the person in the default Room (ADR-0029): it
 * receives `join`, which writes the person into the workspace, to call after locking the Room, keeping the order of
 * locks of ADR-0026: the invite, the workspace row `FOR SHARE`, the Room, then the memberships. #1080: a person whose
 * account has no name gives `name`, written in the same transaction, before the Room's events carry it.
 */
export async function acceptInvite<T>(
  deps: Pick<Deps, "db" | "logger" | "clock">,
  viewer: Viewer,
  input: { token: string; name?: string | undefined },
  enterRooms: (tx: Tx, auth: AuthContext, join: () => Promise<boolean>) => Promise<T>,
): Promise<Result<{ workspace: WorkspaceView; entered: T }, InviteRefusal>> {
  const { token } = input;
  const name = input.name?.trim() ?? "";
  const now = deps.clock.now();
  let outcome: Result<{ found: InviteByToken; entered: T }, InviteRefusal>;
  try {
    outcome = await deps.db.transaction(
      async (tx): Promise<Result<{ found: InviteByToken; entered: T }, InviteRefusal>> => {
        const found = await dangerouslyFindInviteByTokenHash(tx, hashInviteToken(token), { lock: true });
        const refusal = refusalFor(found, viewer, now);
        if (refusal || !found) return err(refusal ?? { code: "invite_not_found" });
        if (isUnnamed(viewer)) {
          if (name === "") return err({ code: "name_required" });
          await nameUnnamedUser(tx, viewer.user.id, viewer.user.name, name);
        }
        const auth: AuthContext = { userId: viewer.user.id, workspaceId: found.workspaceId, role: "member" };
        // ADR-0026: putting a person in a Room from their place in the workspace holds the workspace row first.
        await holdWorkspace(tx, auth);
        let joined: boolean | undefined;
        const entered = await enterRooms(tx, auth, async () => {
          joined = await dangerouslyJoinThroughInvite(tx, found, viewer.user.id, now);
          return joined;
        });
        if (joined === undefined) throw new Error("enterRooms returned without joining the workspace");
        // Already in this workspace since the refusal above was read: the same answer, and the invite stays pending.
        if (!joined) return err({ code: "already_in_workspace" });
        return ok({ found, entered });
      },
    );
  } catch (error) {
    // Two invites of different workspaces accepted at once: each locks only its own invite, so the database
    // decides, and the one that lost gets the same answer as a person already in a workspace.
    if (isSecondWorkspaceRefusal(error)) return err({ code: "already_in_workspace" });
    throw error;
  }
  if (!outcome.ok) return outcome;

  const { found: joined, entered } = outcome.value;
  const actor = { userId: viewer.user.id, workspaceId: joined.workspaceId };
  audit(deps, actor, "invite.accepted", { inviteId: joined.id });
  // The source of the "invites accepted" counter.
  deps.logger.info("invite accepted", {
    inviteId: toPublicId("invite", joined.id),
    workspaceId: toPublicId("workspace", joined.workspaceId),
  });
  return ok({ workspace: { id: joined.workspaceId, name: joined.workspaceName, slug: joined.workspaceSlug }, entered });
}
