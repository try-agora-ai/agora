import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { findAgentManager } from "../identity/index.ts";
import { canManageAgents } from "../policy/index.ts";
import { listSkillRecords } from "./skills.repo.ts";

type AgentSkillChoice = { id: string; name: string; description: string };

/**
 * #644: the active Skills of the workspace, by name, for whoever creates agents, an Owner or a member allowed to (#10),
 * to pick an agent's Skills. Only what the choice needs; the instructions are the Owner's, in Library → Skills.
 */
export async function listAgentSkillChoices(
  deps: Pick<Deps, "db">,
  auth: AuthContext,
): Promise<Result<AgentSkillChoice[], { code: "forbidden" }>> {
  const person = await findAgentManager(deps.db, auth);
  if (!person || !canManageAgents(person)) return err({ code: "forbidden" });
  const records = await listSkillRecords(deps.db, auth);
  return ok(
    records
      .filter((record) => record.status === "active")
      .map((record) => ({ id: record.id, name: record.name, description: record.current.description })),
  );
}
