import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { findAgentManager } from "../identity/index.ts";
import { canManageAgents } from "../policy/index.ts";
import { listSkillRecords } from "./skills.repo.ts";
import { listToolRecords } from "./tools.repo.ts";

type MetisChoices = {
  tools: Array<{ id: string; name: string }>;
  skills: Array<{ id: string; name: string; description: string }>;
};

/**
 * #761, ADR-0083: the Tools and Skills Metis may suggest for an agent, the ones the agent's editor offers (#390,
 * #644): the workspace's active ones, for whoever creates agents. Names and descriptions only: never a token, an
 * account nor a Skill's instructions.
 */
export async function listMetisChoices(
  deps: Pick<Deps, "db">,
  auth: AuthContext,
): Promise<Result<MetisChoices, { code: "forbidden" }>> {
  const person = await findAgentManager(deps.db, auth);
  if (!person || !canManageAgents(person)) return err({ code: "forbidden" });
  const [tools, skills] = await Promise.all([listToolRecords(deps.db, auth), listSkillRecords(deps.db, auth)]);
  return ok({
    tools: tools.map((tool) => ({ id: tool.id, name: tool.name })),
    skills: skills
      .filter((skill) => skill.status === "active")
      .map((skill) => ({ id: skill.id, name: skill.name, description: skill.current.description })),
  });
}
