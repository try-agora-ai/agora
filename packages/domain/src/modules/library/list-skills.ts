import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { findActiveRole } from "../identity/index.ts";
import { canManageSkills } from "../policy/index.ts";
import { AGORA_HELP, BUILD_AGENTS_AND_SKILLS } from "./agora-skills.ts";
import { type SkillView, skillViews } from "./skill-view.ts";
import { listSkillRecords } from "./skills.repo.ts";

/**
 * Every Skill of the workspace, archived ones included, by name, for whoever manages them (#644); first, the Skills of
 * origin Agora (#766), which they read and never edit.
 */
export async function listSkills(
  deps: Pick<Deps, "db">,
  auth: AuthContext,
): Promise<Result<SkillView[], { code: "forbidden" }>> {
  const role = await findActiveRole(deps.db, auth, auth.userId);
  if (!role || !canManageSkills({ role })) return err({ code: "forbidden" });
  return ok([
    AGORA_HELP,
    BUILD_AGENTS_AND_SKILLS,
    ...(await skillViews(deps.db, auth, await listSkillRecords(deps.db, auth))),
  ]);
}
