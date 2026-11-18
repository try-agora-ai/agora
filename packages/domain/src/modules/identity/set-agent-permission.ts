import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { canManageWorkspace } from "../policy/index.ts";
import { audit } from "./audit.ts";
import {
  findAgentCreationOfPeople,
  type MemberView,
  toMemberView,
  type WithAgentGroupMembers,
} from "./list-members.ts";
import { lockWorkspaceAndReadCaller, type MemberRecord, updateCanManageAgents } from "./member.repo.ts";

type SetAgentPermissionError = { code: "forbidden" } | { code: "member_not_found" };

/**
 * An Owner allows a member to create agents, or stops allowing it ("Allow creating agents", #10). For an Owner
 * the flag is kept but changes nothing: an Owner always can.
 */
export async function setAgentPermission(
  deps: Pick<Deps, "db" | "logger" | "clock"> & WithAgentGroupMembers,
  auth: AuthContext,
  input: { userId: string; allowed: boolean },
): Promise<Result<MemberView, SetAgentPermissionError>> {
  const changed = await deps.db.transaction(async (tx): Promise<Result<MemberRecord, SetAgentPermissionError>> => {
    // ADR-0026, order of locks: every change to a person's row in the workspace takes the workspace row first.
    const caller = await lockWorkspaceAndReadCaller(tx, auth);
    // #153: decided with the role read after the lock; an Owner demoted or removed meanwhile is refused. ADR-0107: a
    // Manager does not allow creating agents.
    if (!caller || !canManageWorkspace(caller)) return err({ code: "forbidden" });
    const record = await updateCanManageAgents(tx, auth, input.userId, input.allowed);
    return record ? ok(record) : err({ code: "member_not_found" });
  });
  if (!changed.ok) return changed;
  audit(deps, auth, input.allowed ? "member.agents_allowed" : "member.agents_disallowed", { userId: input.userId });
  return ok(toMemberView(await findAgentCreationOfPeople(deps, auth))(changed.value));
}
