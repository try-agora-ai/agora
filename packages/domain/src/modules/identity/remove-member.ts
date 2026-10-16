import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { canManageWorkspace } from "../policy/index.ts";
import { audit } from "./audit.ts";
import { expireSessionsInWorkspace, isLastOwnerRefusal, lockWorkspace, markMemberRemoved } from "./member.repo.ts";

export type RemoveMemberError = { code: "forbidden" } | { code: "member_not_found" } | { code: "last_owner" };

/**
 * An Owner takes a person out of the workspace, themselves included. In one transaction `leaveRooms` takes the
 * person out of their Rooms (the rooms module, which depends on this one, passes it), then the person leaves the
 * workspace, their row kept and marked removed (ADR-0024), and their sessions in it expire;
 * the database refuses it when it would leave no Owner (ADR-0026).
 */
export async function removeMember<T>(
  deps: Pick<Deps, "db" | "logger" | "clock">,
  auth: AuthContext,
  input: { userId: string },
  leaveRooms: (tx: Tx) => Promise<T>,
): Promise<Result<T, RemoveMemberError>> {
  if (!canManageWorkspace(auth)) return err({ code: "forbidden" });
  let removed: { left: T } | undefined;
  try {
    removed = await deps.db.transaction(async (tx) => {
      // ADR-0026: the removals of a workspace take turns, from before `leaveRooms` lists the person's Rooms. A
      // removal running beside this one could otherwise hand them a Room after the list was read (the person who
      // leaves a Room alone hands it to an Owner who stays), and that Room would stay with someone removed.
      await lockWorkspace(tx, auth);
      const left = await leaveRooms(tx);
      const now = deps.clock.now();
      if (!(await markMemberRemoved(tx, auth, input.userId, now))) return undefined;
      await expireSessionsInWorkspace(tx, auth, input.userId, now);
      return { left };
    });
  } catch (error) {
    if (isLastOwnerRefusal(error)) return err({ code: "last_owner" });
    throw error;
  }
  if (!removed) return err({ code: "member_not_found" });
  audit(deps, auth, "member.removed", { userId: input.userId });
  return ok(removed.left);
}
