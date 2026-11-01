import type { AuthContext } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { findSkillRecords, listVersionSkillIds } from "./skills.repo.ts";
import { listVersionToolIds } from "./tools.repo.ts";

/** A Skill as a run reads it: its current version. ADR-0082: a Skill has no Collections; the agent's knowledge is. */
export type RunSkill = { name: string; whenToUse: string; instructions: string };

/**
 * #644 (ADR-0080): the Skills of the agent version `agentVersionId`, each as it is now, archived ones included: the
 * agents that have one keep using it.
 */
export async function listRunSkills(db: Db | Tx, auth: AuthContext, agentVersionId: string): Promise<RunSkill[]> {
  const skillIds = (await listVersionSkillIds(db, auth, [agentVersionId])).get(agentVersionId) ?? [];
  const records = await findSkillRecords(db, auth, skillIds);
  return records.map((record) => ({
    name: record.current.name,
    whenToUse: record.current.whenToUse,
    instructions: record.current.instructions,
  }));
}

/**
 * #644: the Tools a run of the agent version may ask for: the version's own and those of its Skills as they are now
 * (ADR-0080). Choosing one grants nothing: the Room decides which apply (ADR-0064).
 */
export async function runToolIds(db: Db | Tx, auth: AuthContext, agentVersionId: string): Promise<string[]> {
  const own = (await listVersionToolIds(db, auth, [agentVersionId])).get(agentVersionId) ?? [];
  const skillIds = (await listVersionSkillIds(db, auth, [agentVersionId])).get(agentVersionId) ?? [];
  const skills = await findSkillRecords(db, auth, skillIds);
  return [...new Set([...own, ...skills.flatMap((record) => record.current.toolIds)])].sort();
}
