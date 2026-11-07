import type { WorkspaceRole } from "../../platform/auth-context.ts";
import type { CreationRule } from "./can-manage-agents.ts";

/** A person of the workspace as the permission to manage Skills sees them, read from the database. */
export type SkillCreatorFacts = {
  userId: string;
  role: WorkspaceRole;
  /** Governance → "Who can create Skills" (#996). */
  skillCreation: CreationRule;
  /** Whether they are in an active group chosen for "Who can create Skills". */
  inSkillGroup: boolean;
};

/** Whether the person creates Skills (#996): an Owner always; anyone else by "Who can create Skills". */
export function canCreateSkill(person: SkillCreatorFacts): boolean {
  if (person.role === "owner" || person.skillCreation === "everyone") return true;
  return person.skillCreation === "groups" && person.inSkillGroup;
}

/**
 * Whether the person manages the Skills of the workspace (#644). Without `skill`, whether they create one
 * (`canCreateSkill`). With `skill`, whether they read, edit, archive and restore it: an Owner any Skill; anyone else
 * only the ones they created, and only while they could still create one, as with agents (#996). Choosing a Skill for
 * an agent is the agent's editor's (`canManageAgents`).
 */
export function canManageSkills(person: SkillCreatorFacts, skill?: { createdBy: string }): boolean {
  if (!canCreateSkill(person)) return false;
  return person.role === "owner" || skill === undefined || skill.createdBy === person.userId;
}
