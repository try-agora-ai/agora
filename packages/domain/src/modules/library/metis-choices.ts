import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { canCreateSkill, canManageAgents } from "../policy/index.ts";
import { findCreator } from "./creators.ts";
import { listSkillRecords } from "./skills.repo.ts";
import { listToolRecords } from "./tools.repo.ts";

type MetisChoices = {
  tools: Array<{ id: string; name: string }>;
  skills: Array<{ id: string; name: string; description: string }>;
};

/**
 * #761, ADR-0083: the Tools and Skills Metis may suggest for an agent, the ones the agent's editor offers (#390,
 * #644): the workspace's active ones, for whoever creates agents; `null` for anyone else. Names and descriptions only:
 * never a token, an account nor a Skill's instructions.
 */
export async function listMetisChoices(deps: Pick<Deps, "db">, auth: AuthContext): Promise<MetisChoices | null> {
  const person = await findCreator(deps.db, auth);
  if (!person || !canManageAgents(person)) return null;
  const [tools, skills] = await Promise.all([listToolRecords(deps.db, auth), listSkillRecords(deps.db, auth)]);
  return {
    tools: tools.map((tool) => ({ id: tool.id, name: tool.name })),
    skills: skills
      .filter((skill) => skill.status === "active")
      .map((skill) => ({ id: skill.id, name: skill.name, description: skill.current.description })),
  };
}

/**
 * #764, ADR-0083: the Tools Metis may suggest for a Skill, the ones the Skill's editor offers (#644): the workspace's
 * active ones, for whoever creates Skills (#996); `null` for anyone else. Names only, never a token or an account.
 */
export async function listSkillMetisTools(
  deps: Pick<Deps, "db">,
  auth: AuthContext,
): Promise<Array<{ id: string; name: string }> | null> {
  const person = await findCreator(deps.db, auth);
  if (!person || !canCreateSkill(person)) return null;
  return (await listToolRecords(deps.db, auth)).map((tool) => ({ id: tool.id, name: tool.name }));
}
