import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { holdActiveRole } from "../identity/index.ts";
import { canManageSkills } from "../policy/index.ts";
import { logSkillChange } from "./library-log.ts";
import { checkSkillFields, type SkillResourceError } from "./skill-fields.ts";
import { type SkillView, skillView } from "./skill-view.ts";
import {
  findSkillRecord,
  insertSkill,
  isSkillNameConflict,
  isSkillNameTaken,
  type SkillFields,
} from "./skills.repo.ts";

type CreateSkillError = { code: "forbidden" } | { code: "skill_name_taken" } | SkillResourceError;

/**
 * An Owner creates a Skill (#644): the Skill and its version 1, with its Collections and Tools, in one transaction.
 * `fields` comes in the format of the contract (`SkillBody`: trimmed, within the limits).
 */
export async function createSkill(
  deps: Pick<Deps, "db" | "clock" | "logger">,
  auth: AuthContext,
  fields: SkillFields,
): Promise<Result<SkillView, CreateSkillError>> {
  const now = deps.clock.now();
  const skillId = uuidv7(now);
  let created: Result<SkillView, CreateSkillError>;
  try {
    created = await deps.db.transaction(async (tx) => {
      const role = await holdActiveRole(tx, auth, auth.userId);
      if (!role || !canManageSkills({ role })) return err({ code: "forbidden" as const });
      // A readable answer; the unique index is what guarantees it under concurrency.
      if (await isSkillNameTaken(tx, auth, fields.name)) return err({ code: "skill_name_taken" as const });
      const checked = await checkSkillFields(tx, auth, fields);
      if (!checked.ok) return checked;
      await insertSkill(tx, auth, { skillId, versionId: uuidv7(now), fields: checked.value, now });
      const record = await findSkillRecord(tx, auth, skillId);
      if (!record) throw new Error("A Skill just written was not found");
      return ok(await skillView(tx, auth, record));
    });
  } catch (error) {
    if (isSkillNameConflict(error)) return err({ code: "skill_name_taken" });
    throw error;
  }
  if (created.ok) logSkillChange(deps, auth, "create", { skillId, version: 1 });
  return created;
}
