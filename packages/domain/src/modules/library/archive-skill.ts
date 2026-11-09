import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { canManageSkills } from "../policy/index.ts";
import { holdCreator } from "./creators.ts";
import { logSkillChange } from "./library-log.ts";
import { type SkillView, skillView } from "./skill-view.ts";
import { findSkillRecord, lockSkillRecord, setSkillArchived } from "./skills.repo.ts";

/**
 * Whoever manages a Skill archives it (#644, #996): the row is marked and kept (ADR-0024). It leaves the choices of the agents' editor;
 * the agents that have it keep using it (ADR-0080). Archiving one already archived changes nothing.
 */
export async function archiveSkill(
  deps: Pick<Deps, "db" | "clock" | "logger">,
  auth: AuthContext,
  skillId: string,
): Promise<Result<SkillView, { code: "skill_not_found" }>> {
  const now = deps.clock.now();
  const archived = await deps.db.transaction(async (tx) => {
    const person = await holdCreator(tx, auth);
    if (!person || !canManageSkills(person)) return err({ code: "skill_not_found" as const });
    const record = await lockSkillRecord(tx, auth, skillId);
    if (!record || !canManageSkills(person, record)) return err({ code: "skill_not_found" as const });
    if (record.status === "archived") return ok({ view: await skillView(tx, auth, record), changed: false });
    await setSkillArchived(tx, auth, skillId, now);
    const written = await findSkillRecord(tx, auth, skillId);
    if (!written) throw new Error("A Skill just archived was not found");
    return ok({ view: await skillView(tx, auth, written), changed: true });
  });
  if (!archived.ok) return archived;
  if (archived.value.changed) logSkillChange(deps, auth, "archive", { skillId, version: archived.value.view.version });
  return ok(archived.value.view);
}
