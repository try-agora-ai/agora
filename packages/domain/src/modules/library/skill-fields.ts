import type { AuthContext } from "../../platform/auth-context.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import type { SkillFields } from "./skills.repo.ts";
import { findActiveToolNames } from "./tools.repo.ts";

export type SkillResourceError = { code: "tool_not_found" };

/**
 * #644: the fields a Skill version is written with, its Tools sorted and each once. Every Tool must be an active Tool
 * of the caller's workspace, or the save is refused whole, without telling whether the id is of another workspace.
 * Choosing one grants nothing: the Room decides (ADR-0080).
 */
export async function checkSkillFields(
  tx: Tx,
  auth: AuthContext,
  fields: SkillFields,
): Promise<Result<SkillFields, SkillResourceError>> {
  const toolIds = [...new Set(fields.toolIds)].sort();
  const tools = await findActiveToolNames(tx, auth, toolIds);
  if (!toolIds.every((id) => tools.has(id))) return err({ code: "tool_not_found" });
  return ok({ ...fields, toolIds });
}

/** Whether `fields` say what the version `current` says. */
export const sameSkillFields = (current: SkillFields, fields: SkillFields) =>
  current.name === fields.name &&
  current.description === fields.description &&
  current.whenToUse === fields.whenToUse &&
  current.instructions === fields.instructions &&
  current.toolIds.join() === fields.toolIds.join();
