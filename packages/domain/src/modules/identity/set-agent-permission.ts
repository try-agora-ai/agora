import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { canManageWorkspace } from "../policy/index.ts";
import { audit } from "./audit.ts";
import { type MemberView, toMemberView } from "./list-members.ts";
import { lockWorkspace, updateCanManageAgents } from "./member.repo.ts";

type SetAgentPermissionError = { code: "forbidden" } | { code: "member_not_found" };

/**
 * An Owner allows a member to create agents, or stops allowing it ("Allow creating agents", #10). For an Owner
 * the flag is kept but changes nothing: an Owner always can.
 */
export async function setAgentPermission(
  deps: Pick<Deps, "db" | "logger" | "clock">,
  auth: AuthContext,
  input: { userId: string; allowed: boolean },
): Promise<Result<MemberView, SetAgentPermissionError>> {
  if (!canManageWorkspace(auth)) return err({ code: "forbidden" });
  const changed = await deps.db.transaction(async (tx) => {
    // ADR-0026, order of locks: every change to a person's row in the workspace takes the workspace row first.
    await lockWorkspace(tx, auth);
    return updateCanManageAgents(tx, auth, input.userId, input.allowed);
  });
  if (!changed) return err({ code: "member_not_found" });
  audit(deps, auth, input.allowed ? "member.agents_allowed" : "member.agents_disallowed", { userId: input.userId });
  return ok(toMemberView(changed));
}
