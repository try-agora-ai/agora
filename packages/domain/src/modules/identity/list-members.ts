import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { canManageAgents, canManageWorkspace } from "../policy/index.ts";
import { type InviteView, listPendingInvites, toInviteView } from "./invite.repo.ts";
import { listMemberRecords, type MemberRecord } from "./member.repo.ts";

/** A person of the workspace as Members shows them. */
export type MemberView = Omit<MemberRecord, "canManageAgents"> & { canCreateAgents: boolean };

export const toMemberView = ({ canManageAgents: allowed, ...member }: MemberRecord): MemberView => ({
  ...member,
  canCreateAgents: canManageAgents({ userId: member.userId, role: member.role, canManageAgents: allowed }),
});

/** Members, as an Owner sees it: the people of the workspace and the open invites (#10). Only Owners see it. */
export async function listMembers(
  deps: Pick<Deps, "db" | "clock">,
  auth: AuthContext,
): Promise<Result<{ members: MemberView[]; invites: InviteView[] }, { code: "forbidden" }>> {
  if (!canManageWorkspace(auth)) return err({ code: "forbidden" });
  const [members, invites] = await Promise.all([listMemberRecords(deps.db, auth), listPendingInvites(deps.db, auth)]);
  const now = deps.clock.now();
  return ok({ members: members.map(toMemberView), invites: invites.map((invite) => toInviteView(invite, now)) });
}
