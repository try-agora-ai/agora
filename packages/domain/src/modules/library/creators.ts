import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { type CreationFacts, findCreationFacts, holdCreationFacts } from "../identity/index.ts";
import { type AgentManagerFacts, canCreateSkill, type SkillCreatorFacts } from "../policy/index.ts";
import { findGovernanceSubjectsOf } from "./governance.repo.ts";

/** The caller as `canCreateAgent`, `canManageAgents`, `canCreateSkill` and `canManageSkills` see them. */
export type CreatorFacts = AgentManagerFacts & SkillCreatorFacts;

async function withGroups(db: Db | Tx, auth: AuthContext, facts: CreationFacts | undefined) {
  if (!facts) return undefined;
  const subjects = await findGovernanceSubjectsOf(db, auth, auth.userId);
  return { ...facts, inAgentGroup: subjects.has("agents"), inSkillGroup: subjects.has("skills") };
}

/** The caller as the catalog of agents and Skills shows them, without a lock; `undefined` out of the workspace. */
export async function findCreator(db: Db | Tx, auth: AuthContext): Promise<CreatorFacts | undefined> {
  return withGroups(db, auth, await findCreationFacts(db, auth));
}

/**
 * The same, holding the workspace row `FOR SHARE` until the transaction ends (ADR-0026), for a change of the catalog.
 * The groups are read after it without taking their rows: only the paths of a group take them (ADR-0105), so a creation
 * that runs while the person leaves a chosen group is decided as before the leaving, never on a half-written change.
 */
export async function holdCreator(tx: Tx, auth: AuthContext): Promise<CreatorFacts | undefined> {
  return withGroups(tx, auth, await holdCreationFacts(tx, auth));
}

/** #996: whether "Who can create Skills" lets the caller create one now, which shows Library → Skills. */
export async function mayCreateSkills(deps: Pick<Deps, "db">, auth: AuthContext): Promise<boolean> {
  const person = await findCreator(deps.db, auth);
  return person !== undefined && canCreateSkill(person);
}
