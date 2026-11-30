import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { canManageAgents } from "../policy/index.ts";
import { versionCollections, type WithAgentCollections } from "./agent-collections.ts";
import type { WithAgentCreators } from "./agent-creators.ts";
import { logAgentChange, logAgentRefusal } from "./agent-log.ts";
import { versionSkills, type WithAgentSkills } from "./agent-skills.ts";
import { versionTools, type WithAgentTools } from "./agent-tools.ts";
import { type AgentView, toAgentView } from "./agent-view.ts";
import {
  type AgentFields,
  type AgentRecord,
  countActiveAgents,
  findModelChoice,
  findWrittenAgentRecord,
  insertAgent,
  isAgentNameConflict,
  isAgentNameTaken,
} from "./agents.repo.ts";
import { allowedModelsOf, listSupportedModels, modelOfChoice } from "./models.ts";

type CreateAgentError =
  | { code: "forbidden" }
  | { code: "model_not_supported" }
  | { code: "agent_name_taken" }
  | { code: "tool_not_found" }
  | { code: "skill_not_found" }
  | { code: "collection_not_found" }
  | { code: "knowledge_forbidden" };

/**
 * An Owner, or a member an Owner allowed, creates an agent (#16): the agent and its version 1, in one transaction.
 * `fields` comes already in the format of the contract (`AgentBody`: trimmed, within the limits).
 */
export async function createAgent(
  deps: Pick<Deps, "db" | "clock" | "logger" | "modelProviders"> &
    WithAgentTools &
    WithAgentSkills &
    WithAgentCollections &
    WithAgentCreators,
  auth: AuthContext,
  fields: AgentFields,
  /**
   * #1409 (ADR-0170): whether an agent created without Collections reads the Company, as one a person creates through
   * the API or the onboarding does. Seeds and fixtures leave it out and get exactly the Collections they name.
   */
  options: {
    readsCompanyByDefault?: boolean;
    /**
     * #1410 (ADR-0175): the team template's agent this one is written for (`<template>.<key>`). Another click that
     * wrote it at the same time answers `agent_name_taken`, as a namesake does: the caller reads it again by this key.
     */
    templateAgent?: string;
  } = {},
): Promise<Result<AgentView, CreateAgentError>> {
  // Outside the transaction: a provider may answer slowly, and nothing is locked yet.
  const catalog = await listSupportedModels(deps, auth);
  const now = deps.clock.now();
  const agentId = uuidv7(now);
  let outcome: { ok: true; record: AgentRecord; activeAgents: number } | { ok: false; error: CreateAgentError };
  try {
    outcome = await deps.db.transaction(async (tx) => {
      const actor = await deps.agentCreators.hold(tx, auth);
      if (!actor || !canManageAgents(actor)) return { ok: false, error: { code: "forbidden" } } as const;
      const { models } = allowedModelsOf(catalog, await findModelChoice(tx, auth));
      if (!models.some((model) => model.id === fields.model)) {
        return { ok: false, error: { code: "model_not_supported" } } as const;
      }
      // #1292: the version keeps the provider's id and how it is reached, out of the catalog's choice.
      const stored = { ...fields, ...modelOfChoice(fields.model) };
      // A readable answer; the unique index is what guarantees it under concurrency.
      if (await isAgentNameTaken(tx, auth, fields.name)) {
        return { ok: false, error: { code: "agent_name_taken" } } as const;
      }
      // #384: the Tools chosen, each an active one of the workspace.
      const tools = await versionTools(tx, deps.agentTools, auth, fields.toolIds, []);
      if (!tools.ok) return tools;
      const skills = await versionSkills(tx, deps.agentSkills, auth, fields.skillIds, []);
      if (!skills.ok) return skills;
      // #753 (ADR-0082): the Collections chosen, each an active one of the workspace the creator reads. #1409
      // (ADR-0170): none chosen, the agent reads the Company, written in its version as any other Collection.
      const company =
        options.readsCompanyByDefault === true &&
        fields.collectionIds === undefined &&
        (await deps.agentCollections.companyCollectionId(tx, auth));
      const collections = await versionCollections(tx, deps.agentCollections, auth, {
        actor,
        agent: undefined,
        requested: company ? [company] : fields.collectionIds,
        current: [],
      });
      if (!collections.ok) return collections;
      const versionId = uuidv7(now);
      await insertAgent(tx, auth, { agentId, versionId, fields: stored, now, templateAgent: options.templateAgent });
      await deps.agentTools.giveVersionTools(tx, auth, { agentId, versionId, toolIds: tools.value, now });
      await deps.agentSkills.giveVersionSkills(tx, auth, { agentId, versionId, skillIds: skills.value, now });
      const { collectionIds } = collections.value;
      await deps.agentCollections.giveVersionCollections(tx, auth, { agentId, versionId, collectionIds, now });
      const record = await findWrittenAgentRecord(tx, auth, agentId);
      return { ok: true, record, activeAgents: await countActiveAgents(tx, auth) } as const;
    });
  } catch (error) {
    if (isAgentNameConflict(error)) return err({ code: "agent_name_taken" });
    throw error;
  }
  if (!outcome.ok) {
    if (outcome.error.code === "forbidden") logAgentRefusal(deps, auth, "create");
    return outcome;
  }
  logAgentChange(deps, auth, "create", { agentId, version: 1, activeAgents: outcome.activeAgents });
  return ok(await toAgentView(deps, auth, outcome.record));
}
