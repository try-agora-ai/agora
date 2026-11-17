import type { Deps } from "../../deps.ts";
import type { AuthContext, WorkspaceRole } from "../../platform/auth-context.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { canManageWorkspace } from "../policy/index.ts";
import { audit } from "./audit.ts";
import {
  findAgentCreationOfPeople,
  type MemberView,
  toMemberView,
  type WithAgentGroupMembers,
} from "./list-members.ts";
import { isLastOwnerRefusal, lockWorkspaceAndReadCaller, type MemberRecord, updateMemberRole } from "./member.repo.ts";

type ChangeWorkspaceRoleError = { code: "forbidden" } | { code: "member_not_found" } | { code: "last_owner" };

/**
 * An Owner names a person Owner, Manager or member, themselves included; a Manager names nobody (ADR-0107). The workspace never
 * stays without an Owner: the database refuses it in the same transaction (ADR-0026). Demoting keeps
 * `can_manage_agents` as it was. In the same transaction, after the role is written, `changeRoomAccess` suspends or
 * brings the person back in their Rooms (the library module, which depends on this one, passes it, ADR-0054); a
 * refused change writes neither.
 */
export async function setWorkspaceRole<T>(
  deps: Pick<Deps, "db" | "logger" | "clock"> & WithAgentGroupMembers,
  auth: AuthContext,
  input: { userId: string; role: WorkspaceRole },
  changeRoomAccess: (tx: Tx) => Promise<T>,
): Promise<Result<{ member: MemberView; changed: T }, ChangeWorkspaceRoleError>> {
  let changed: Result<{ record: MemberRecord; changed: T }, ChangeWorkspaceRoleError>;
  try {
    changed = await deps.db.transaction(
      async (tx): Promise<Result<{ record: MemberRecord; changed: T }, ChangeWorkspaceRoleError>> => {
        // ADR-0026, order of locks: the workspace row before the person's. The last-Owner trigger takes the
        // workspace row after the update; a removal takes it first, and in the other order the two deadlock.
        const caller = await lockWorkspaceAndReadCaller(tx, auth);
        // #153: decided with the role read after the lock; an Owner demoted or removed meanwhile is refused.
        if (!caller || !canManageWorkspace(caller)) return err({ code: "forbidden" });
        const record = await updateMemberRole(tx, auth, input.userId, input.role);
        if (!record) return err({ code: "member_not_found" });
        return ok({ record, changed: await changeRoomAccess(tx) });
      },
    );
  } catch (error) {
    if (isLastOwnerRefusal(error)) return err({ code: "last_owner" });
    throw error;
  }
  if (!changed.ok) return changed;
  audit(deps, auth, "member.role_changed", { userId: input.userId }, { role: input.role });
  const rule = await findAgentCreationOfPeople(deps, auth);
  return ok({ member: toMemberView(rule)(changed.value.record), changed: changed.value.changed });
}
