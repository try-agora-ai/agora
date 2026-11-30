import type { AuthContext } from "../../platform/auth-context.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { uuidv7 } from "../../platform/ids.ts";
import type { WithAgentCollections } from "./agent-collections.ts";
import type { WithAgentSkills } from "./agent-skills.ts";
import { toolsOfVersion, type WithAgentTools } from "./agent-tools.ts";
import { insertVersion, listAgentNames, lockAgentRecord, setCurrentVersion } from "./agents.repo.ts";

/**
 * ADR-0168: a Tool just connected is every active agent's: each gets a new version, as it is plus the Tool, saved by
 * the Owner who connected it, in the transaction that created the Tool. The version keeps saying which Tools a run had
 * (#384), and the Owner takes the Tool away from an agent in its editor, as any other. The ids of the agents given it.
 */
export async function giveToolToActiveAgents(
  tx: Tx,
  deps: WithAgentTools & WithAgentSkills & WithAgentCollections,
  auth: AuthContext,
  input: { toolId: string; now: Date },
): Promise<string[]> {
  const given: string[] = [];
  for (const { id } of await listAgentNames(tx, auth)) {
    // ADR-0026: the workspace row, held by the caller, before each agent's row, as an edit takes them.
    const agent = await lockAgentRecord(tx, auth, id);
    if (agent?.origin !== "workspace" || agent.status !== "active") continue;
    const tools = await toolsOfVersion(tx, deps.agentTools, auth, agent.current.id);
    if (tools.includes(input.toolId)) continue;
    const versionId = uuidv7(input.now);
    const { current } = agent;
    const fields = {
      name: current.name,
      description: current.description,
      instructions: current.instructions,
      model: current.model,
      modelAccess: current.modelAccess,
      reasoningLevel: current.reasoningLevel,
    };
    await insertVersion(tx, auth, { agentId: id, versionId, number: current.number + 1, fields, now: input.now });
    const toolIds = [...tools, input.toolId].sort();
    await deps.agentTools.giveVersionTools(tx, auth, { agentId: id, versionId, toolIds, now: input.now });
    const skillIds = (await deps.agentSkills.versionSkillIds(tx, auth, [current.id])).get(current.id) ?? [];
    await deps.agentSkills.giveVersionSkills(tx, auth, { agentId: id, versionId, skillIds, now: input.now });
    const collectionIds =
      (await deps.agentCollections.versionCollectionIds(tx, auth, [current.id])).get(current.id) ?? [];
    await deps.agentCollections.giveVersionCollections(tx, auth, {
      agentId: id,
      versionId,
      collectionIds,
      now: input.now,
    });
    await setCurrentVersion(tx, auth, id, { versionId, name: current.name });
    given.push(id);
  }
  return given;
}
