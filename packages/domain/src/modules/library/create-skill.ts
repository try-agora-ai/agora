import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { canCreateSkill } from "../policy/index.ts";
import { holdCreator } from "./creators.ts";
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
 * Whoever "Who can create Skills" allows creates a Skill (#644, #996): the Skill and its version 1, with its Collections and Tools, in one transaction.
 * `fields` comes in the format of the contract (`SkillBody`: trimmed, within the limits).
 */
export async function createSkill(
  deps: Pick<Deps, "db" | "clock" | "logger">,
  auth: AuthContext,
  fields: SkillFields,
): Promise<Result<SkillView, CreateSkillError>> {
  let created: Result<SkillView, CreateSkillError>;
  try {
    created = await deps.db.transaction((tx) => createSkillIn(tx, deps, auth, fields));
  } catch (error) {
    if (isSkillNameConflict(error)) return err({ code: "skill_name_taken" });
    throw error;
  }
  if (created.ok) logSkillChange(deps, auth, "create", { skillId: created.value.id, version: 1 });
  return created;
}

/**
 * The same creation inside the caller's transaction, for a use case whose Skill commits with something else (#848).
 * The caller logs it after the commit, and takes a violation of the name's index for `skill_name_taken`.
 */
export async function createSkillIn(
  tx: Tx,
  deps: Pick<Deps, "clock">,
  auth: AuthContext,
  fields: SkillFields,
): Promise<Result<SkillView, CreateSkillError>> {
  const now = deps.clock.now();
  const skillId = uuidv7(now);
  const person = await holdCreator(tx, auth);
  if (!person || !canCreateSkill(person)) return err({ code: "forbidden" });
  // A readable answer; the unique index is what guarantees it under concurrency.
  if (await isSkillNameTaken(tx, auth, fields.name)) return err({ code: "skill_name_taken" });
  const checked = await checkSkillFields(tx, auth, fields);
  if (!checked.ok) return checked;
  await insertSkill(tx, auth, { skillId, versionId: uuidv7(now), fields: checked.value, now });
  const record = await findSkillRecord(tx, auth, skillId);
  if (!record) throw new Error("A Skill just written was not found");
  return ok(await skillView(tx, auth, record));
}
