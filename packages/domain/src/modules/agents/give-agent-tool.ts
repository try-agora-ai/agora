import type { AuthContext } from "../../platform/auth-context.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { collectionsOfVersion, type WithAgentCollections } from "./agent-collections.ts";
import { skillsOfVersion, type WithAgentSkills } from "./agent-skills.ts";
import { toolsOfVersion, versionTools, type WithAgentTools } from "./agent-tools.ts";
import { insertVersion, lockAgentRecord, setCurrentVersion } from "./agents.repo.ts";

type GiveAgentToolError = { code: "agent_not_found" } | { code: "agent_archived" } | { code: "tool_not_found" };

/**
 * #1405: an Owner's acceptance of an agent's request for a Tool, inside the caller's transaction, which decided the
 * permission: a new version of the agent, the same as its current one with the Tool added, made by the Owner; earlier
 * versions stay as they were, as an edit leaves them. The agent's row is locked first (ADR-0026: after the workspace's,
 * before a Room's). Its knowledge is the same, so no Room changes. `given: false` when the version already has the Tool.
 */
export async function giveAgentTool(
  tx: Tx,
  deps: WithAgentTools & WithAgentSkills & WithAgentCollections,
  auth: AuthContext,
  input: { agentId: string; toolId: string; now: Date },
): Promise<Result<{ given: boolean; version: number }, GiveAgentToolError>> {
  const agent = await lockAgentRecord(tx, auth, input.agentId);
  if (agent?.origin !== "workspace") return err({ code: "agent_not_found" });
  if (agent.status === "archived") return err({ code: "agent_archived" });
  const current = await toolsOfVersion(tx, deps.agentTools, auth, agent.current.id);
  if (current.includes(input.toolId)) return ok({ given: false, version: agent.current.number });
  // The active ones it has, as an edit that leaves the Tools out keeps them, and the one asked for, which must be active.
  const kept = await versionTools(tx, deps.agentTools, auth, undefined, current);
  if (!kept.ok) return kept;
  const tools = await versionTools(tx, deps.agentTools, auth, [...kept.value, input.toolId], current);
  if (!tools.ok) return tools;
  // Its Skills and Collections as they are, archived Skills included, as an edit that leaves them out keeps them.
  const skillIds = await skillsOfVersion(tx, deps.agentSkills, auth, agent.current.id);
  const collectionIds = await collectionsOfVersion(tx, deps.agentCollections, auth, agent.current.id);
  const { id: _, number, createdBy: __, systemChange: ___, ...fields } = agent.current;
  const versionId = uuidv7(input.now);
  const version = number + 1;
  await insertVersion(tx, auth, { agentId: input.agentId, versionId, number: version, fields, now: input.now });
  const given = { agentId: input.agentId, versionId, now: input.now };
  await deps.agentTools.giveVersionTools(tx, auth, { ...given, toolIds: tools.value });
  await deps.agentSkills.giveVersionSkills(tx, auth, { ...given, skillIds });
  await deps.agentCollections.giveVersionCollections(tx, auth, { ...given, collectionIds });
  await setCurrentVersion(tx, auth, input.agentId, { versionId, name: agent.current.name });
  return ok({ given: true, version });
}
