import { type GovernanceChange, getGovernance, setGovernance } from "../modules/library/governance.ts";
import type { CreationRule } from "../modules/policy/index.ts";
import type { AuthContext } from "../platform/auth-context.ts";
import type { makeTestDeps } from "./deps.ts";

/** Sets one Governance option as an Owner would, keeping the other as it is; throws on a refusal. */
export async function setCreationRule(
  deps: ReturnType<typeof makeTestDeps>,
  owner: AuthContext,
  option: keyof GovernanceChange,
  rule: CreationRule,
  groupIds: string[] = [],
): Promise<void> {
  const current = await getGovernance(deps, owner);
  if (!current.ok) throw new Error(current.error.code);
  const { agentCreation, skillCreation } = current.value;
  const change: GovernanceChange = {
    agentCreation: { rule: agentCreation.rule, groupIds: agentCreation.groups.map((group) => group.id) },
    skillCreation: { rule: skillCreation.rule, groupIds: skillCreation.groups.map((group) => group.id) },
    [option]: { rule, groupIds },
  };
  const changed = await setGovernance(deps, owner, change);
  if (!changed.ok) throw new Error(changed.error.code);
}
