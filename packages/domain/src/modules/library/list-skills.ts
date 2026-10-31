import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { findActiveRole } from "../identity/index.ts";
import { canManageSkills } from "../policy/index.ts";
import { type SkillView, skillViews } from "./skill-view.ts";
import { listSkillRecords } from "./skills.repo.ts";

/** Every Skill of the workspace, archived ones included, by name, for whoever manages them (#644). */
export async function listSkills(
  deps: Pick<Deps, "db">,
  auth: AuthContext,
): Promise<Result<SkillView[], { code: "forbidden" }>> {
  const role = await findActiveRole(deps.db, auth, auth.userId);
  if (!role || !canManageSkills({ role })) return err({ code: "forbidden" });
  return ok(await skillViews(deps.db, auth, await listSkillRecords(deps.db, auth)));
}
