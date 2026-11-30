import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import {
  audit,
  dangerouslyJoinAsMember,
  dangerouslyLockPendingInviteFor,
  dangerouslyMarkInviteAccepted,
  findWorkspace,
  holdWorkspace,
  isSecondWorkspaceRefusal,
  nameUnnamedUserByEmail,
  type Viewer,
  type WorkspaceView,
} from "../identity/index.ts";
import { canJoinInvitedWorkspace, type InvitedJoinRefusal } from "../policy/index.ts";
import { announceEntered, type EntryAccess, enterDefaultRoom } from "../rooms/index.ts";

/**
 * #1413 (ADR-0173): a person without a workspace, whose confirmed address a member invited, joins that workspace as a
 * member, with its default Room, without the invite's link: open sign-up takes them there instead of creating their
 * own. The invite is read again in the transaction and held `FOR UPDATE`, before the workspace row and the Room, in the
 * order of locks of ADR-0026, so that joining by it and by its link at once uses it once. A workspace that did not
 * invite them answers as one that does not exist.
 */
export async function joinInvitedWorkspace(
  deps: Pick<Deps, "db" | "redis" | "logger" | "clock">,
  viewer: Viewer,
  input: { workspaceId: string },
  entry: EntryAccess,
): Promise<Result<WorkspaceView, InvitedJoinRefusal>> {
  // Refused before the invite is read, so an unconfirmed address learns nothing of the workspace.
  const early = canJoinInvitedWorkspace({
    inWorkspace: viewer.auth !== null,
    emailVerified: viewer.user.emailVerified,
    inviteOpen: true,
  });
  if (early) return err(early);
  const email = viewer.user.email.trim().toLowerCase();
  const now = deps.clock.now();
  const auth: AuthContext = { userId: viewer.user.id, workspaceId: input.workspaceId, role: "member" };
  let outcome: Result<{ inviteId: string; entered: Awaited<ReturnType<typeof enterDefaultRoom>> }, InvitedJoinRefusal>;
  try {
    outcome = await deps.db.transaction(async (tx) => {
      const invite = await dangerouslyLockPendingInviteFor(tx, email, input.workspaceId, now);
      const refusal = canJoinInvitedWorkspace({
        inWorkspace: false,
        emailVerified: viewer.user.emailVerified,
        inviteOpen: invite !== undefined,
      });
      if (refusal || !invite) return err(refusal ?? { code: "workspace_not_found" as const });
      await holdWorkspace(tx, auth);
      // Before the Room's event, which carries the person's name; an account from the email link has none (#1080).
      await nameUnnamedUserByEmail(tx, auth.userId);
      let joined: boolean | undefined;
      const entered = await enterDefaultRoom(
        tx,
        deps,
        auth,
        async () => {
          joined = await dangerouslyJoinAsMember(tx, auth.workspaceId, auth.userId, now);
          if (joined) await dangerouslyMarkInviteAccepted(tx, invite.inviteId);
          return joined;
        },
        entry,
      );
      if (joined === undefined) throw new Error("enterDefaultRoom returned without joining the workspace");
      if (!joined) return err({ code: "already_in_workspace" as const });
      return ok({ inviteId: invite.inviteId, entered });
    });
  } catch (error) {
    // Another workspace joined or created meanwhile: the database decides, with the same answer.
    if (isSecondWorkspaceRefusal(error)) return err({ code: "already_in_workspace" });
    throw error;
  }
  if (!outcome.ok) return outcome;
  const { inviteId, entered } = outcome.value;
  await announceEntered(deps, entered);
  audit(deps, auth, "invite.accepted", { inviteId });
  // The source of the "invites accepted" counter, as for the invite's link.
  deps.logger.info("invite accepted", {
    inviteId: toPublicId("invite", inviteId),
    workspaceId: toPublicId("workspace", auth.workspaceId),
  });
  const workspace = await findWorkspace(deps.db, auth, auth.workspaceId);
  if (!workspace) throw new Error("the workspace just joined is gone");
  return ok(workspace);
}
