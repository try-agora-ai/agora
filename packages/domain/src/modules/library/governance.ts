import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import {
  audit,
  type CreationRules,
  findCreationRules,
  lockWorkspaceAndReadCaller,
  updateCreationRules,
} from "../identity/index.ts";
import { type CreationRule, canManageWorkspace } from "../policy/index.ts";
import {
  findActiveGroupIds,
  type GovernanceSubject,
  listGovernanceGroups,
  replaceGovernanceGroups,
} from "./governance.repo.ts";

/** A Governance option (#948, #996): the rule and, with `groups`, the active groups chosen, by name. */
export type CreationOption = { rule: CreationRule; groups: Array<{ id: string; name: string }> };

/** Manage → Governance: the workspace's rules an Owner sets. */
export type GovernanceView = { agentCreation: CreationOption; skillCreation: CreationOption };

/** What an Owner saves: each option with the ids of the groups it names when it is `groups`. */
export type GovernanceChange = Record<keyof GovernanceView, { rule: CreationRule; groupIds: string[] }>;

type GovernanceError = { code: "forbidden" } | { code: "group_not_found" };

const SUBJECTS = [
  { option: "agentCreation", subject: "agents", action: "workspace.agent_creation_changed" },
  { option: "skillCreation", subject: "skills", action: "workspace.skill_creation_changed" },
] as const satisfies ReadonlyArray<{ option: keyof CreationRules; subject: GovernanceSubject; action: string }>;

async function readGovernance(db: Db | Tx, auth: AuthContext): Promise<GovernanceView | undefined> {
  const rules = await findCreationRules(db, auth);
  if (!rules) return undefined;
  const chosen = await listGovernanceGroups(db, auth);
  const option = (subject: GovernanceSubject, rule: CreationRule): CreationOption => ({
    rule,
    groups: chosen.filter((group) => group.subject === subject).map(({ id, name }) => ({ id, name })),
  });
  return {
    agentCreation: option("agents", rules.agentCreation),
    skillCreation: option("skills", rules.skillCreation),
  };
}

/** Governance as an Owner sees it. Only Owners see it, as Members. */
export async function getGovernance(
  deps: Pick<Deps, "db">,
  auth: AuthContext,
): Promise<Result<GovernanceView, { code: "forbidden" }>> {
  if (!canManageWorkspace(auth)) return err({ code: "forbidden" });
  const governance = await readGovernance(deps.db, auth);
  return governance ? ok(governance) : err({ code: "forbidden" });
}

const sameOption = (before: CreationOption, after: CreationOption) =>
  before.rule === after.rule && before.groups.map((g) => g.id).join() === after.groups.map((g) => g.id).join();

/**
 * An Owner sets "Who can create agents" and "Who can create Skills" (#948, #996): Everyone, Owners only (with the
 * per-person permission of Members, for agents), or the chosen groups. Taking the workspace row first makes a create,
 * edit or archive, which holds it `FOR SHARE`, decide on the rules before or after the change, never on one half
 * written; and a change of a group, which also holds it `FOR SHARE` (ADR-0105), cannot remove a group being chosen.
 */
export async function setGovernance(
  deps: Pick<Deps, "db" | "logger" | "clock">,
  auth: AuthContext,
  change: GovernanceChange,
): Promise<Result<GovernanceView, GovernanceError>> {
  const changed = await deps.db.transaction(
    async (tx): Promise<Result<{ before: GovernanceView; after: GovernanceView }, GovernanceError>> => {
      // #153: decided with the role read after the lock; an Owner demoted or removed meanwhile is refused.
      const caller = await lockWorkspaceAndReadCaller(tx, auth);
      if (!caller || !canManageWorkspace(caller)) return err({ code: "forbidden" });
      const before = await readGovernance(tx, auth);
      if (!before) return err({ code: "forbidden" });
      const named = SUBJECTS.flatMap(({ option }) => (change[option].rule === "groups" ? change[option].groupIds : []));
      const active = await findActiveGroupIds(tx, auth, named);
      if (!named.every((id) => active.has(id))) return err({ code: "group_not_found" });
      await updateCreationRules(tx, auth, {
        agentCreation: change.agentCreation.rule,
        skillCreation: change.skillCreation.rule,
      });
      const now = deps.clock.now();
      for (const { option, subject } of SUBJECTS) {
        const { rule, groupIds } = change[option];
        await replaceGovernanceGroups(tx, auth, subject, rule === "groups" ? groupIds : [], now);
      }
      const after = await readGovernance(tx, auth);
      if (!after) throw new Error("The workspace disappeared while its row was locked");
      return ok({ before, after });
    },
  );
  if (!changed.ok) return changed;
  const { before, after } = changed.value;
  for (const { option, action } of SUBJECTS) {
    if (sameOption(before[option], after[option])) continue;
    const groups = after[option].groups.map((group) => toPublicId("group", group.id)).join(",");
    audit(deps, auth, action, { workspaceId: auth.workspaceId }, { to: after[option].rule, groups });
  }
  return ok(after);
}
