import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { type AgentCreation, canManageAgents, canManagePeople } from "../policy/index.ts";
import { type InviteView, listPendingInvites, toInviteView } from "./invite.repo.ts";
import { findCreationRules, listMemberRecords, type MemberRecord } from "./member.repo.ts";

/**
 * A person of the workspace as Members shows them. `canCreateAgents` is whether they create agents now, under the
 * workspace's rule (#1115); `allowedToCreateAgents`, whether an Owner allowed them ("Allow creating agents", #10).
 */
export type MemberView = Omit<MemberRecord, "canManageAgents"> & {
  canCreateAgents: boolean;
  allowedToCreateAgents: boolean;
};

/**
 * #1115: the people of the caller's workspace in an active group chosen for "Who can create agents". Handed in by the
 * Library, which keeps the groups and depends on this module (as `AgentCreators`, #996).
 */
export type WithAgentGroupMembers = {
  agentGroupMembers: (db: Db | Tx, auth: AuthContext) => Promise<ReadonlySet<string>>;
};

/** "Who can create agents" of the caller's workspace, as it holds for each of its people. */
export type AgentCreationOfPeople = { agentCreation: AgentCreation; inAgentGroup: ReadonlySet<string> };

/** The workspace's rule for creating agents now; a workspace that is gone lets only its Owners, as it denies by default. */
export async function findAgentCreationOfPeople(
  deps: Pick<Deps, "db"> & WithAgentGroupMembers,
  auth: AuthContext,
): Promise<AgentCreationOfPeople> {
  const agentCreation = (await findCreationRules(deps.db, auth))?.agentCreation ?? "owners";
  const inAgentGroup = agentCreation === "groups" ? await deps.agentGroupMembers(deps.db, auth) : new Set<string>();
  return { agentCreation, inAgentGroup };
}

/** #1115: decided by `canManageAgents` without an agent, the same call that decides creating one (`createAgent`). */
export const toMemberView =
  (rule: AgentCreationOfPeople) =>
  ({ canManageAgents: allowed, ...member }: MemberRecord): MemberView => ({
    ...member,
    canCreateAgents: canManageAgents({
      userId: member.userId,
      role: member.role,
      canManageAgents: allowed,
      agentCreation: rule.agentCreation,
      inAgentGroup: rule.inAgentGroup.has(member.userId),
    }),
    allowedToCreateAgents: allowed,
  });

/** People: the people of the workspace and the open invites (#10). Only Owners and Managers see it (ADR-0107). */
export async function listMembers(
  deps: Pick<Deps, "db" | "clock"> & WithAgentGroupMembers,
  auth: AuthContext,
): Promise<Result<{ members: MemberView[]; invites: InviteView[] }, { code: "forbidden" }>> {
  if (!canManagePeople(auth)) return err({ code: "forbidden" });
  const [members, invites, rule] = await Promise.all([
    listMemberRecords(deps.db, auth),
    listPendingInvites(deps.db, auth),
    findAgentCreationOfPeople(deps, auth),
  ]);
  const now = deps.clock.now();
  return ok({
    members: members.map(toMemberView(rule)),
    invites: invites.map((invite) => toInviteView(invite, now)),
  });
}
