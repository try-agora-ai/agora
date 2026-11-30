import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { canManageAgents } from "../policy/index.ts";
import { collectionsOfVersion, type WithAgentCollections } from "./agent-collections.ts";
import type { WithAgentCreators } from "./agent-creators.ts";
import { logAgentChange, logAgentRefusal } from "./agent-log.ts";
import { skillsOfVersion, type WithAgentSkills } from "./agent-skills.ts";
import { toolsOfVersion, type WithAgentTools } from "./agent-tools.ts";
import { type AgentView, seesAgent, toAgentView } from "./agent-view.ts";
import {
  type AgentRecord,
  countActiveAgents,
  findWrittenAgentRecord,
  insertVersion,
  isAgentNameConflict,
  isAgentNameTaken,
  lockAgentRecord,
  releaseTakenTemplateAgent,
  setArchived,
  setCurrentVersion,
} from "./agents.repo.ts";

type RestoreError = { code: "agent_not_found" } | { code: "forbidden" } | { code: "agent_name_taken" };

type Outcome =
  | {
      ok: true;
      record: AgentRecord;
      restored: { version: number; activeAgents: number; renamed: boolean } | "already";
    }
  | { ok: false; error: RestoreError };

/**
 * Brings an archived agent back to the Workspace tab, working again in the same Rooms (#16). Its name may have been
 * taken by another agent in the meantime: then `name` is the new one, saved as a new version in the same transaction.
 */
export async function restoreAgent(
  deps: Pick<Deps, "db" | "clock" | "logger" | "modelProviders"> &
    WithAgentTools &
    WithAgentSkills &
    WithAgentCollections &
    WithAgentCreators,
  auth: AuthContext,
  agentId: string,
  input: { name?: string },
): Promise<Result<AgentView, RestoreError>> {
  const now = deps.clock.now();
  let outcome: Outcome;
  try {
    outcome = await deps.db.transaction(async (tx): Promise<Outcome> => {
      // ADR-0026, order of locks: the workspace row, where the authorization is read, before the agent's row.
      const actor = await deps.agentCreators.hold(tx, auth);
      const agent = await lockAgentRecord(tx, auth, agentId);
      if (agent?.origin !== "workspace") return { ok: false, error: { code: "agent_not_found" } };
      if (!actor || !canManageAgents(actor, agent)) {
        // #945: who neither sees nor manages the agent is answered as for one that does not exist.
        const seen = await seesAgent(tx, deps.agentCollections, auth, agent);
        return { ok: false, error: { code: seen ? "forbidden" : "agent_not_found" } };
      }
      if (agent.status === "active") return { ok: true, record: agent, restored: "already" };
      const name = input.name ?? agent.name;
      if (await isAgentNameTaken(tx, auth, name, agentId)) return { ok: false, error: { code: "agent_name_taken" } };
      let version = agent.current.number;
      if (name !== agent.name) {
        const versionId = uuidv7(now);
        version += 1;
        // #1292: and the same way to its model, or a version by API key would run by the subscription.
        // #1302: and the same reasoning level.
        const { description, instructions, model, modelAccess, reasoningLevel } = agent.current;
        const fields = { name, description, instructions, model, modelAccess, reasoningLevel };
        await insertVersion(tx, auth, { agentId, versionId, number: version, fields, now });
        // #384: the same Tools as the version it renames.
        const toolIds = await toolsOfVersion(tx, deps.agentTools, auth, agent.current.id);
        await deps.agentTools.giveVersionTools(tx, auth, { agentId, versionId, toolIds, now });
        // #644: and the same Skills.
        const skillIds = await skillsOfVersion(tx, deps.agentSkills, auth, agent.current.id);
        await deps.agentSkills.giveVersionSkills(tx, auth, { agentId, versionId, skillIds, now });
        // #753 (ADR-0082): and the same Collections.
        const collectionIds = await collectionsOfVersion(tx, deps.agentCollections, auth, agent.current.id);
        await deps.agentCollections.giveVersionCollections(tx, auth, { agentId, versionId, collectionIds, now });
        await setCurrentVersion(tx, auth, agentId, { versionId, name });
      }
      // #1410 (ADR-0175): a template agent replaced while archived comes back without the template's identity.
      await releaseTakenTemplateAgent(tx, auth, agentId);
      await setArchived(tx, auth, agentId, null);
      const record = await findWrittenAgentRecord(tx, auth, agentId);
      const activeAgents = await countActiveAgents(tx, auth);
      return { ok: true, record, restored: { version, activeAgents, renamed: name !== agent.name } };
    });
  } catch (error) {
    if (isAgentNameConflict(error)) return err({ code: "agent_name_taken" });
    throw error;
  }
  if (!outcome.ok) {
    if (outcome.error.code === "forbidden") logAgentRefusal(deps, auth, "restore", agentId);
    return outcome;
  }
  if (outcome.restored !== "already") logAgentChange(deps, auth, "restore", { agentId, ...outcome.restored });
  return ok(await toAgentView(deps, auth, outcome.record));
}
