import type { Deps } from "../../deps.ts";
import type { AuthContext, WorkspaceRole } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { canManageWorkspace } from "../policy/index.ts";
import { audit } from "./audit.ts";
import { type MemberView, toMemberView } from "./list-members.ts";
import { isLastOwnerRefusal, lockWorkspace, type MemberRecord, updateMemberRole } from "./member.repo.ts";

type ChangeWorkspaceRoleError = { code: "forbidden" } | { code: "member_not_found" } | { code: "last_owner" };

/**
 * An Owner promotes a member to Owner or demotes an Owner to member, themselves included. The workspace never
 * stays without an Owner: the database refuses it in the same transaction (ADR-0026). Demoting keeps
 * `can_manage_agents` as it was.
 */
export async function changeWorkspaceRole(
  deps: Pick<Deps, "db" | "logger" | "clock">,
  auth: AuthContext,
  input: { userId: string; role: WorkspaceRole },
): Promise<Result<MemberView, ChangeWorkspaceRoleError>> {
  if (!canManageWorkspace(auth)) return err({ code: "forbidden" });
  let changed: MemberRecord | undefined;
  try {
    changed = await deps.db.transaction(async (tx) => {
      // ADR-0026, order of locks: the workspace row before the person's. The last-Owner trigger takes the
      // workspace row after the update; a removal takes it first, and in the other order the two deadlock.
      await lockWorkspace(tx, auth);
      return updateMemberRole(tx, auth, input.userId, input.role);
    });
  } catch (error) {
    if (isLastOwnerRefusal(error)) return err({ code: "last_owner" });
    throw error;
  }
  if (!changed) return err({ code: "member_not_found" });
  audit(deps, auth, "member.role_changed", { userId: input.userId }, { role: input.role });
  return ok(toMemberView(changed));
}
