import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { canManageSkills } from "../policy/index.ts";
import { AGORA_HELP, BUILD_AGENTS_AND_SKILLS } from "./agora-skills.ts";
import { findCreator } from "./creators.ts";
import { type SkillView, skillViews } from "./skill-view.ts";
import { listSkillRecords } from "./skills.repo.ts";

/**
 * The Skills of the workspace the caller manages, archived ones included, by name (#644, #996); first, the Skills of
 * origin Agora (#766), which they read and never edit.
 */
export async function listSkills(
  deps: Pick<Deps, "db">,
  auth: AuthContext,
): Promise<Result<SkillView[], { code: "forbidden" }>> {
  const person = await findCreator(deps.db, auth);
  if (!person || !canManageSkills(person)) return err({ code: "forbidden" });
  // #996: anyone but an Owner sees only the Skills they created, the ones they manage.
  const records = (await listSkillRecords(deps.db, auth)).filter((record) => canManageSkills(person, record));
  return ok([AGORA_HELP, BUILD_AGENTS_AND_SKILLS, ...(await skillViews(deps.db, auth, records))]);
}
