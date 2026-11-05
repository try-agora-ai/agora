import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { findActiveRole } from "../identity/index.ts";
import { canManageSkills } from "../policy/index.ts";
import { AGORA_HELP, BUILD_AGENTS_AND_SKILLS } from "./agora-skills.ts";
import { type SkillView, skillView } from "./skill-view.ts";
import { findSkillRecord } from "./skills.repo.ts";

/**
 * One Skill of the workspace, archived or not, for whoever manages the Skills (#644). Anyone else gets the same answer
 * as for a Skill that does not exist, so its existence is not revealed.
 */
export async function getSkill(
  deps: Pick<Deps, "db">,
  auth: AuthContext,
  skillId: string,
): Promise<Result<SkillView, { code: "skill_not_found" }>> {
  const role = await findActiveRole(deps.db, auth, auth.userId);
  if (!role || !canManageSkills({ role })) return err({ code: "skill_not_found" });
  // #766: a Skill of origin Agora is read from the code, as every workspace has it.
  if (skillId === AGORA_HELP.id) return ok(AGORA_HELP);
  if (skillId === BUILD_AGENTS_AND_SKILLS.id) return ok(BUILD_AGENTS_AND_SKILLS);
  const record = await findSkillRecord(deps.db, auth, skillId);
  if (!record) return err({ code: "skill_not_found" });
  return ok(await skillView(deps.db, auth, record));
}
