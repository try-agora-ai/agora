import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import type { SupportedModel } from "../../ports/model-provider.ts";
import { canManageAgents } from "../policy/index.ts";
import { collectionsOfVersion, versionCollections, type WithAgentCollections } from "./agent-collections.ts";
import type { WithAgentCreators } from "./agent-creators.ts";
import { logAgentChange, logAgentRefusal } from "./agent-log.ts";
import type { RoomNotice, WithAgentRooms } from "./agent-rooms.ts";
import { skillsOfVersion, versionSkills, type WithAgentSkills } from "./agent-skills.ts";
import { sameTools, toolsOfVersion, versionTools, type WithAgentTools } from "./agent-tools.ts";
import { type AgentView, seesAgent, toAgentView } from "./agent-view.ts";
import {
  type AgentFields,
  type AgentRecord,
  type AgentVersionRecord,
  countActiveAgents,
  findModelChoice,
  findWrittenAgentRecord,
  insertVersion,
  isAgentNameConflict,
  isAgentNameTaken,
  lockAgentRecord,
  setCurrentVersion,
} from "./agents.repo.ts";
import { allowedModelsOf, choiceOfVersion, listSupportedModels, modelOfChoice } from "./models.ts";

type EditAgentError =
  | { code: "agent_not_found" }
  | { code: "forbidden" }
  | { code: "agent_archived" }
  | { code: "model_not_supported" }
  | { code: "agent_name_taken" }
  | { code: "tool_not_found" }
  | { code: "skill_not_found" }
  | { code: "collection_not_found" }
  | { code: "knowledge_forbidden" };

type Saved = { version: number; activeAgents: number; renamed: boolean; notices: RoomNotice[] } | "unchanged";
type Outcome = { ok: true; record: AgentRecord; saved: Saved } | { ok: false; error: EditAgentError };

/** #1292: `fields.model` is the catalog's choice, which a version from before #1292 runs as by `choiceOfVersion`. */
const unchanged = (current: AgentVersionRecord, fields: AgentFields, catalog: SupportedModel[]) =>
  current.name === fields.name &&
  current.description === fields.description &&
  current.instructions === fields.instructions &&
  choiceOfVersion(current, catalog) === fields.model &&
  // #1302: an edit that leaves the level out keeps the agent's.
  current.reasoningLevel === (fields.reasoningLevel ?? current.reasoningLevel);

/**
 * The creator, while still allowed, or an Owner saves the agent's fields (#16). A change writes a new version and
 * points the agent at it, with its name, in one transaction; the earlier versions stay as they were. Saving without
 * a change writes nothing. Mentions keep the agent's id, so a new name shows in past messages too. #384: the Tools are
 * part of the version, as `versionTools` decides them; #644: and the Skills, as `versionSkills` does.
 */
export async function editAgent(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger" | "modelProviders"> &
    WithAgentTools &
    WithAgentSkills &
    WithAgentCollections &
    WithAgentCreators &
    WithAgentRooms,
  auth: AuthContext,
  agentId: string,
  fields: AgentFields,
): Promise<Result<AgentView, EditAgentError>> {
  // Outside the transaction: a provider may answer slowly, and nothing is locked yet.
  const catalog = await listSupportedModels(deps, auth);
  const now = deps.clock.now();
  let outcome: Outcome;
  try {
    outcome = await deps.db.transaction(async (tx) => {
      // ADR-0026, order of locks: the workspace row, where the authorization is read, before the agent's row.
      const actor = await deps.agentCreators.hold(tx, auth);
      const agent = await lockAgentRecord(tx, auth, agentId);
      if (agent?.origin !== "workspace") return { ok: false, error: { code: "agent_not_found" } } as const;
      if (!actor || !canManageAgents(actor, agent)) {
        // #945: who neither sees nor manages the agent is answered as for one that does not exist.
        const seen = await seesAgent(tx, deps.agentCollections, auth, agent);
        return { ok: false, error: { code: seen ? "forbidden" : "agent_not_found" } } as const;
      }
      if (agent.status === "archived") return { ok: false, error: { code: "agent_archived" } } as const;
      // #757 (ADR-0026): the agent's Rooms, held by id under its row and before its Collections, for what the change
      // of its knowledge writes in them.
      const roomIds = await deps.agentRooms.holdRooms(tx, auth, agentId);
      const { models } = allowedModelsOf(catalog, await findModelChoice(tx, auth));
      if (!models.some((model) => model.id === fields.model)) {
        return { ok: false, error: { code: "model_not_supported" } } as const;
      }
      const current = await toolsOfVersion(tx, deps.agentTools, auth, agent.current.id);
      const tools = await versionTools(tx, deps.agentTools, auth, fields.toolIds, current);
      if (!tools.ok) return tools;
      const currentSkills = await skillsOfVersion(tx, deps.agentSkills, auth, agent.current.id);
      const skills = await versionSkills(tx, deps.agentSkills, auth, fields.skillIds, currentSkills);
      if (!skills.ok) return skills;
      // #753 (ADR-0082): the Collections, which whoever saves must read, before and after.
      const collections = await versionCollections(tx, deps.agentCollections, auth, {
        actor,
        agent,
        requested: fields.collectionIds,
        current: await collectionsOfVersion(tx, deps.agentCollections, auth, agent.current.id),
      });
      if (!collections.ok) return collections;
      // Unchanged against the Tools the agent still has: one retired since is not a change of the editor's.
      const kept = await versionTools(tx, deps.agentTools, auth, undefined, current);
      if (
        unchanged(agent.current, fields, catalog) &&
        kept.ok &&
        sameTools(tools.value, kept.value) &&
        sameTools(skills.value, currentSkills) &&
        sameTools(collections.value.collectionIds, collections.value.kept)
      ) {
        return { ok: true, record: agent, saved: "unchanged" } as const;
      }
      // Its own name in other capitals is not taken; another active agent's is. The unique index guarantees it.
      if (await isAgentNameTaken(tx, auth, fields.name, agentId)) {
        return { ok: false, error: { code: "agent_name_taken" } } as const;
      }
      const versionId = uuidv7(now);
      const version = agent.current.number + 1;
      // #1292: the version keeps the provider's id and how it is reached, out of the catalog's choice.
      const stored = {
        ...fields,
        ...modelOfChoice(fields.model),
        reasoningLevel: fields.reasoningLevel ?? agent.current.reasoningLevel,
      };
      await insertVersion(tx, auth, { agentId, versionId, number: version, fields: stored, now });
      await deps.agentTools.giveVersionTools(tx, auth, { agentId, versionId, toolIds: tools.value, now });
      await deps.agentSkills.giveVersionSkills(tx, auth, { agentId, versionId, skillIds: skills.value, now });
      const { collectionIds } = collections.value;
      await deps.agentCollections.giveVersionCollections(tx, auth, { agentId, versionId, collectionIds, now });
      await setCurrentVersion(tx, auth, agentId, { versionId, name: fields.name });
      // #757 (ADR-0082): the edit is never refused because of a Room: each one follows the new knowledge, or suspends
      // the agent where a member does not read it.
      const notices = await deps.agentRooms.applyKnowledge(tx, deps, auth, {
        agentId,
        name: fields.name,
        roomIds,
        collectionIds,
      });
      const record = await findWrittenAgentRecord(tx, auth, agentId);
      const activeAgents = await countActiveAgents(tx, auth);
      return {
        ok: true,
        record,
        saved: { version, activeAgents, renamed: agent.name !== fields.name, notices },
      } as const;
    });
  } catch (error) {
    if (isAgentNameConflict(error)) return err({ code: "agent_name_taken" });
    throw error;
  }
  if (!outcome.ok) {
    if (outcome.error.code === "forbidden") logAgentRefusal(deps, auth, "edit", agentId);
    return outcome;
  }
  if (outcome.saved !== "unchanged") {
    const { notices, ...saved } = outcome.saved;
    logAgentChange(deps, auth, "edit", { agentId, ...saved });
    await deps.agentRooms.announce(deps, auth, { agentId, notices });
  }
  return ok(await toAgentView(deps, auth, outcome.record));
}
