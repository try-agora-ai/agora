import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { type AgentCreation, canManageWorkspace } from "../policy/index.ts";
import { audit } from "./audit.ts";
import { findAgentCreation, lockWorkspaceAndReadCaller, updateAgentCreation } from "./member.repo.ts";

/** Manage → Governance (#948): the workspace's rules an Owner sets. */
export type GovernanceView = { agentCreation: AgentCreation };

type GovernanceError = { code: "forbidden" };

/** Governance as an Owner sees it. Only Owners see it, as Members. */
export async function getGovernance(
  deps: Pick<Deps, "db">,
  auth: AuthContext,
): Promise<Result<GovernanceView, GovernanceError>> {
  if (!canManageWorkspace(auth)) return err({ code: "forbidden" });
  const agentCreation = await findAgentCreation(deps.db, auth);
  return agentCreation ? ok({ agentCreation }) : err({ code: "forbidden" });
}

/**
 * An Owner sets "Who can create agents" (#948): Everyone, or Owners only with the per-person permission of Members.
 * Taking the workspace row first makes a create, edit or archive of an agent, which holds it `FOR SHARE`, decide on
 * the value before or after the change, never on one half written.
 */
export async function setAgentCreation(
  deps: Pick<Deps, "db" | "logger" | "clock">,
  auth: AuthContext,
  agentCreation: AgentCreation,
): Promise<Result<GovernanceView, GovernanceError>> {
  const changed = await deps.db.transaction(async (tx): Promise<Result<GovernanceView, GovernanceError>> => {
    // #153: decided with the role read after the lock; an Owner demoted or removed meanwhile is refused.
    const caller = await lockWorkspaceAndReadCaller(tx, auth);
    if (!caller || !canManageWorkspace(caller)) return err({ code: "forbidden" });
    await updateAgentCreation(tx, auth, agentCreation);
    return ok({ agentCreation });
  });
  if (changed.ok)
    audit(deps, auth, "workspace.agent_creation_changed", { workspaceId: auth.workspaceId }, { to: agentCreation });
  return changed;
}
