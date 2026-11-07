import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { canManageSkills } from "../policy/index.ts";
import { holdCreator } from "./creators.ts";
import { logSkillChange } from "./library-log.ts";
import { checkSkillFields, type SkillResourceError, sameSkillFields } from "./skill-fields.ts";
import { type SkillView, skillView } from "./skill-view.ts";
import {
  findSkillRecord,
  insertSkillVersion,
  isSkillNameConflict,
  isSkillNameTaken,
  lockSkillRecord,
  type SkillFields,
  setSkillCurrentVersion,
} from "./skills.repo.ts";

type EditSkillError =
  | { code: "skill_not_found" }
  | { code: "skill_archived" }
  | { code: "skill_name_taken" }
  | SkillResourceError;

/**
 * Whoever manages a Skill saves its fields (#644, #996): a change writes a new version and points the Skill at it, in one transaction;
 * the earlier versions stay as they were. The next runs of the agents that use it read the new one (ADR-0080). Saving
 * without a change writes nothing. Anyone else is answered as for a Skill that does not exist.
 */
export async function editSkill(
  deps: Pick<Deps, "db" | "clock" | "logger">,
  auth: AuthContext,
  skillId: string,
  fields: SkillFields,
): Promise<Result<SkillView, EditSkillError>> {
  const now = deps.clock.now();
  let edited: Result<{ view: SkillView; version: number | null }, EditSkillError>;
  try {
    edited = await deps.db.transaction(async (tx) => {
      // ADR-0026, order of locks: the workspace row, where the role is read, before the Skill's row.
      const person = await holdCreator(tx, auth);
      if (!person || !canManageSkills(person)) return err({ code: "skill_not_found" as const });
      const record = await lockSkillRecord(tx, auth, skillId);
      if (!record || !canManageSkills(person, record)) return err({ code: "skill_not_found" as const });
      if (record.status === "archived") return err({ code: "skill_archived" as const });
      const checked = await checkSkillFields(tx, auth, fields);
      if (!checked.ok) return checked;
      if (sameSkillFields(record.current, checked.value)) {
        return ok({ view: await skillView(tx, auth, record), version: null });
      }
      if (await isSkillNameTaken(tx, auth, fields.name, skillId)) return err({ code: "skill_name_taken" as const });
      const versionId = uuidv7(now);
      const version = record.current.number + 1;
      await insertSkillVersion(tx, auth, { skillId, versionId, number: version, fields: checked.value, now });
      await setSkillCurrentVersion(tx, auth, skillId, { versionId, name: fields.name });
      const written = await findSkillRecord(tx, auth, skillId);
      if (!written) throw new Error("A Skill just written was not found");
      return ok({ view: await skillView(tx, auth, written), version });
    });
  } catch (error) {
    if (isSkillNameConflict(error)) return err({ code: "skill_name_taken" });
    throw error;
  }
  if (!edited.ok) return edited;
  if (edited.value.version !== null) logSkillChange(deps, auth, "edit", { skillId, version: edited.value.version });
  return ok(edited.value.view);
}
