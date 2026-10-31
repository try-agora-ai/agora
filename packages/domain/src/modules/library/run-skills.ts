import type { AuthContext } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { listRoomCollectionRecords } from "./room-collections.repo.ts";
import { findSkillRecords, listVersionSkillIds } from "./skills.repo.ts";
import { listVersionToolIds } from "./tools.repo.ts";

/** A Skill as a run reads it: its current version, and the names of its Collections the Room uses. */
export type RunSkill = { name: string; whenToUse: string; instructions: string; collectionNames: string[] };

/**
 * #644 (ADR-0079): the Skills of the agent version `agentVersionId`, each as it is now, archived ones included: the
 * agents that have one keep using it. Of its Collections, only the ones the Room `roomId` uses are named; the others
 * grant nothing there, as the search reaches only the Room's (ADR-0059).
 */
export async function listRunSkills(
  db: Db | Tx,
  auth: AuthContext,
  input: { agentVersionId: string; roomId: string },
): Promise<RunSkill[]> {
  const skillIds = (await listVersionSkillIds(db, auth, [input.agentVersionId])).get(input.agentVersionId) ?? [];
  if (skillIds.length === 0) return [];
  const records = await findSkillRecords(db, auth, skillIds);
  const roomCollections = new Map(
    (await listRoomCollectionRecords(db, auth, input.roomId)).map((record) => [record.collectionId, record.name]),
  );
  return records.map((record) => ({
    name: record.current.name,
    whenToUse: record.current.whenToUse,
    instructions: record.current.instructions,
    collectionNames: record.current.collectionIds.flatMap((id) => {
      const name = roomCollections.get(id);
      return name === undefined ? [] : [name];
    }),
  }));
}

/**
 * #644: the Tools a run of the agent version may ask for: the version's own and those of its Skills as they are now
 * (ADR-0079). Choosing one grants nothing: the Room decides which apply (ADR-0064).
 */
export async function runToolIds(db: Db | Tx, auth: AuthContext, agentVersionId: string): Promise<string[]> {
  const own = (await listVersionToolIds(db, auth, [agentVersionId])).get(agentVersionId) ?? [];
  const skillIds = (await listVersionSkillIds(db, auth, [agentVersionId])).get(agentVersionId) ?? [];
  const skills = await findSkillRecords(db, auth, skillIds);
  return [...new Set([...own, ...skills.flatMap((record) => record.current.toolIds)])].sort();
}
