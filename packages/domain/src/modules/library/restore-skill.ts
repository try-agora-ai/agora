import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { canManageSkills } from "../policy/index.ts";
import { holdCreator } from "./creators.ts";
import { logSkillChange } from "./library-log.ts";
import { type SkillView, skillView } from "./skill-view.ts";
import {
  findSkillRecord,
  isSkillNameConflict,
  isSkillNameTaken,
  lockSkillRecord,
  setSkillArchived,
} from "./skills.repo.ts";

type RestoreSkillError = { code: "skill_not_found" } | { code: "skill_name_taken" };

/**
 * Whoever manages an archived Skill restores it (#644, #996): it is offered to the agents again. Another active Skill may have taken
 * its name in the meantime: then it stays archived until one of them is renamed.
 */
export async function restoreSkill(
  deps: Pick<Deps, "db" | "logger">,
  auth: AuthContext,
  skillId: string,
): Promise<Result<SkillView, RestoreSkillError>> {
  let restored: Result<{ view: SkillView; changed: boolean }, RestoreSkillError>;
  try {
    restored = await deps.db.transaction(async (tx) => {
      const person = await holdCreator(tx, auth);
      if (!person || !canManageSkills(person)) return err({ code: "skill_not_found" as const });
      const record = await lockSkillRecord(tx, auth, skillId);
      if (!record || !canManageSkills(person, record)) return err({ code: "skill_not_found" as const });
      if (record.status === "active") return ok({ view: await skillView(tx, auth, record), changed: false });
      if (await isSkillNameTaken(tx, auth, record.name, skillId)) return err({ code: "skill_name_taken" as const });
      await setSkillArchived(tx, auth, skillId, null);
      const written = await findSkillRecord(tx, auth, skillId);
      if (!written) throw new Error("A Skill just restored was not found");
      return ok({ view: await skillView(tx, auth, written), changed: true });
    });
  } catch (error) {
    if (isSkillNameConflict(error)) return err({ code: "skill_name_taken" });
    throw error;
  }
  if (!restored.ok) return restored;
  if (restored.value.changed) logSkillChange(deps, auth, "restore", { skillId, version: restored.value.view.version });
  return ok(restored.value.view);
}
