import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { canManageMembers } from "../policy/index.ts";
import { audit } from "./audit.ts";
import { deleteMember, deleteSessionsInWorkspace, isLastOwnerRefusal } from "./member.repo.ts";

type RemoveMemberError = { code: "forbidden" } | { code: "member_not_found" } | { code: "last_owner" };

/**
 * An Owner takes a person out of the workspace, themselves included. In one transaction the person leaves the
 * workspace and its Rooms and their sessions in it end; the database refuses it when it would leave no Owner
 * (ADR-0024).
 */
export async function removeMember(
  deps: Pick<Deps, "db" | "logger" | "clock">,
  auth: AuthContext,
  input: { userId: string },
): Promise<Result<null, RemoveMemberError>> {
  if (!canManageMembers(auth)) return err({ code: "forbidden" });
  let removed: boolean;
  try {
    removed = await deps.db.transaction(async (tx) => {
      if (!(await deleteMember(tx, auth, input.userId))) return false;
      await deleteSessionsInWorkspace(tx, auth, input.userId);
      return true;
    });
  } catch (error) {
    if (isLastOwnerRefusal(error)) return err({ code: "last_owner" });
    throw error;
  }
  if (!removed) return err({ code: "member_not_found" });
  audit(deps, auth, "member.removed", { userId: input.userId });
  return ok(null);
}
