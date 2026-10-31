import type { AuthContext } from "../../platform/auth-context.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { listCollectionRecords } from "./library.repo.ts";
import type { SkillFields } from "./skills.repo.ts";
import { findActiveToolNames } from "./tools.repo.ts";

export type SkillResourceError = { code: "collection_not_found" } | { code: "tool_not_found" };

/**
 * #644: the fields a Skill version is written with, its resources sorted and each once. Every Collection must be an
 * active one of the caller's workspace and every Tool an active Tool of it, or the save is refused whole, without
 * telling whether the id is of another workspace. Choosing one grants nothing: the Room decides (ADR-0079).
 */
export async function checkSkillFields(
  tx: Tx,
  auth: AuthContext,
  fields: SkillFields,
): Promise<Result<SkillFields, SkillResourceError>> {
  const collectionIds = [...new Set(fields.collectionIds)].sort();
  const toolIds = [...new Set(fields.toolIds)].sort();
  if (collectionIds.length > 0) {
    const active = new Set((await listCollectionRecords(tx, auth)).map((record) => record.id));
    if (!collectionIds.every((id) => active.has(id))) return err({ code: "collection_not_found" });
  }
  const tools = await findActiveToolNames(tx, auth, toolIds);
  if (!toolIds.every((id) => tools.has(id))) return err({ code: "tool_not_found" });
  return ok({ ...fields, collectionIds, toolIds });
}

/** Whether `fields` say what the version `current` says. */
export const sameSkillFields = (current: SkillFields, fields: SkillFields) =>
  current.name === fields.name &&
  current.description === fields.description &&
  current.whenToUse === fields.whenToUse &&
  current.instructions === fields.instructions &&
  current.collectionIds.join() === fields.collectionIds.join() &&
  current.toolIds.join() === fields.toolIds.join();
