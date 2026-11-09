import { type GovernanceChange, setGovernance } from "../modules/library/governance.ts";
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
  const changed = await setGovernance(deps, owner, { [option]: { rule, groupIds } });
  if (!changed.ok) throw new Error(changed.error.code);
}
