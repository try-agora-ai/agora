import type { AuthContext } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { err, ok, type Result } from "../../platform/result.ts";

/**
 * #644: the Skills of the agent versions, as the Library keeps them. Handed in by the Library, as `AgentTools`
 * (ADR-0064), because the Library depends on this module through the Rooms.
 */
export type AgentSkills = {
  /** The Skills of the caller's workspace among `skillIds`, archived ones included, by id. */
  skillNames(
    db: Db | Tx,
    auth: AuthContext,
    skillIds: string[],
  ): Promise<Map<string, { name: string; archived: boolean }>>;
  /** The Skills each version was given, by version. */
  versionSkillIds(db: Db | Tx, auth: AuthContext, versionIds: string[]): Promise<Map<string, string[]>>;
  /** Gives the version written in `tx` its Skills; never changed afterwards. */
  giveVersionSkills(
    tx: Tx,
    auth: AuthContext,
    input: { agentId: string; versionId: string; skillIds: string[]; now: Date },
  ): Promise<void>;
};

/** What the use cases that write or show an agent need of its Skills. */
export type WithAgentSkills = { agentSkills: AgentSkills };

/**
 * The Skills a new version of an agent is written with, sorted. `requested` left out keeps the ones of the version it
 * follows (`current`). Given, each one must be an active Skill of the caller's workspace or one `current` already has:
 * an archived Skill leaves the choices but keeps working for the agents that have it (ADR-0080). Otherwise the save is
 * refused whole (`skill_not_found`).
 */
export async function versionSkills(
  tx: Tx,
  agentSkills: AgentSkills,
  auth: AuthContext,
  requested: string[] | undefined,
  current: string[],
): Promise<Result<string[], { code: "skill_not_found" }>> {
  const wanted = [...new Set(requested ?? current)].sort();
  if (requested === undefined) return ok(wanted);
  const known = await agentSkills.skillNames(tx, auth, wanted);
  const allowed = (skillId: string) => {
    const found = known.get(skillId);
    return found !== undefined && (!found.archived || current.includes(skillId));
  };
  return wanted.every(allowed) ? ok(wanted) : err({ code: "skill_not_found" });
}

/** The Skills the version `versionId` was given. */
export async function skillsOfVersion(
  db: Db | Tx,
  agentSkills: AgentSkills,
  auth: AuthContext,
  versionId: string,
): Promise<string[]> {
  return (await agentSkills.versionSkillIds(db, auth, [versionId])).get(versionId) ?? [];
}
