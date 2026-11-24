import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import type { Tx } from "../../platform/db/tx.ts";
import type { ReasoningLevel } from "../../ports/agent-runtime.ts";
import { findPeopleNames } from "../identity/index.ts";
import { canManageAgents, canSeeAgent, canSeeCollection } from "../policy/index.ts";
import type { AgentCollections, WithAgentCollections } from "./agent-collections.ts";
import type { WithAgentCreators } from "./agent-creators.ts";
import type { WithAgentSkills } from "./agent-skills.ts";
import type { WithAgentTools } from "./agent-tools.ts";
import type { AgentRecord, SystemChange } from "./agents.repo.ts";
import { choiceOfVersion, listSupportedModels } from "./models.ts";

type Author = { id: string; name: string | null };

/** An agent as the person asking sees it in the catalog. */
export type AgentView = {
  id: string;
  name: string;
  description: string;
  instructions: string;
  model: { id: string; name: string };
  /** #1302: how much the current version's model reasons before it answers. */
  reasoningLevel: ReasoningLevel;
  version: number;
  archived: boolean;
  createdBy: Author;
  /** Who saved the current version; `null` when Agora saved it itself (#1309), for the reason in `editReason`. */
  editedBy: Author | null;
  editReason: SystemChange | null;
  canManage: boolean;
  /** #384: the active Tools of its current version, by name; one retired since is no longer shown. */
  tools: Array<{ id: string; name: string }>;
  /** #644: the Skills of its current version, by name; an archived one still works for it (ADR-0080). */
  skills: Array<{ id: string; name: string; archived: boolean }>;
  /**
   * #753 (ADR-0082): the active Collections of its current version the caller reads, by name; the others only counted,
   * so a name never reaches someone who cannot see the Collection. One removed since is neither.
   */
  collections: Array<{ id: string; name: string }>;
  hiddenCollectionCount: number;
};

type ActiveCollection = [string, { hasActiveGrant: boolean; audience?: string }];

/** #945: whether the caller sees an agent of these active Collections, as the session's role and their grants stand. */
function seenWith(auth: AuthContext, active: ActiveCollection[]): boolean {
  const ids = (keep: (facts: ActiveCollection[1]) => boolean) =>
    active.filter(([, facts]) => keep(facts)).map(([id]) => id);
  return canSeeAgent(
    {
      role: auth.role,
      grantedCollectionIds: ids((facts) => facts.hasActiveGrant),
      openCollectionIds: ids((facts) => facts.audience === "open"),
    },
    active.map(([id]) => id),
  );
}

/**
 * #945: whether the caller sees the agent outside the Rooms (`canSeeAgent`), from the active Collections of its current
 * version; for the reads and changes by id that answer as for an agent that does not exist.
 */
export async function seesAgent(
  db: Db | Tx,
  agentCollections: AgentCollections,
  auth: AuthContext,
  record: { current: Pick<AgentRecord["current"], "id"> },
): Promise<boolean> {
  const known = [...(await agentCollections.versionCollectionIds(db, auth, [record.current.id])).values()].flat();
  const facts = await agentCollections.collectionFacts(db, auth, known);
  return seenWith(
    auth,
    [...facts].filter(([, each]) => each.active),
  );
}

/**
 * Turns agents of the caller's workspace into what the caller sees, with who may change each. With `onlySeen`, the
 * agents the caller does not see outside the Rooms (`canSeeAgent`, #945) are left out, as if they did not exist.
 */
export async function toAgentViews(
  deps: Pick<Deps, "db" | "modelProviders"> &
    WithAgentTools &
    WithAgentSkills &
    WithAgentCollections &
    WithAgentCreators,
  auth: AuthContext,
  records: AgentRecord[],
  options: { onlySeen?: boolean } = {},
): Promise<{ agents: AgentView[]; canCreate: boolean }> {
  const authors = [...new Set(records.flatMap((record) => [record.createdBy, record.current.createdBy]))];
  const [viewer, names, models] = await Promise.all([
    deps.agentCreators.find(deps.db, auth),
    findPeopleNames(deps.db, auth, authors),
    listSupportedModels(deps, auth),
  ]);
  const modelNames = new Map(models.map((model) => [model.id, model.name]));
  // #1292: the agent shows the choice it runs as, the subscription's or the API key's.
  const modelOf = (version: AgentRecord["current"]) => {
    const id = choiceOfVersion(version, models);
    return { id, name: modelNames.get(id) ?? version.model };
  };
  const versionTools = await deps.agentTools.versionToolIds(
    deps.db,
    auth,
    records.map((record) => record.current.id),
  );
  const toolNames = await deps.agentTools.activeToolNames(deps.db, auth, [
    ...new Set([...versionTools.values()].flat()),
  ]);
  const toolsOf = (record: AgentRecord) =>
    (versionTools.get(record.current.id) ?? [])
      .flatMap((id) => {
        const name = toolNames.get(id);
        return name === undefined ? [] : [{ id, name }];
      })
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  const versionSkills = await deps.agentSkills.versionSkillIds(
    deps.db,
    auth,
    records.map((record) => record.current.id),
  );
  const skillNames = await deps.agentSkills.skillNames(deps.db, auth, [...new Set([...versionSkills.values()].flat())]);
  const skillsOf = (record: AgentRecord) =>
    (versionSkills.get(record.current.id) ?? [])
      .flatMap((id) => {
        const found = skillNames.get(id);
        return found === undefined ? [] : [{ id, ...found }];
      })
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  const versionCollections = await deps.agentCollections.versionCollectionIds(
    deps.db,
    auth,
    records.map((record) => record.current.id),
  );
  const collectionFacts = await deps.agentCollections.collectionFacts(deps.db, auth, [
    ...new Set([...versionCollections.values()].flat()),
  ]);
  // A Collection removed since is no longer the agent's to show, nor to count, nor to keep it from being seen.
  const activeCollectionsOf = (record: AgentRecord) =>
    [...collectionFacts].filter(
      ([id, facts]) => facts.active && (versionCollections.get(record.current.id)?.includes(id) ?? false),
    );
  const collectionsOf = (record: AgentRecord) => {
    const active = activeCollectionsOf(record);
    // The session's role: the view only shows the agent, and saving reads the role again under a lock.
    const readable = active.filter(([, facts]) => canSeeCollection(auth, facts));
    return {
      // Active Collections have names unique in the workspace: the name alone orders them.
      collections: readable
        .map(([id, facts]) => ({ id, name: facts.name }))
        .sort((a, b) => a.name.localeCompare(b.name)),
      hiddenCollectionCount: active.length - readable.length,
    };
  };
  // A person who left the workspace keeps their id on the agents they created; the name is no longer shown.
  const author = (id: string): Author => ({ id, name: names.get(id) ?? null });
  // The session's role, as for the Collections shown: a read, nothing is decided under a lock.
  const shown = options.onlySeen ? records.filter((record) => seenWith(auth, activeCollectionsOf(record))) : records;
  return {
    agents: shown.map((record) => ({
      id: record.id,
      name: record.name,
      description: record.current.description,
      instructions: record.current.instructions,
      model: modelOf(record.current),
      reasoningLevel: record.current.reasoningLevel,
      version: record.current.number,
      archived: record.status === "archived",
      createdBy: author(record.createdBy),
      // #1309: a version Agora saved is no person's, though its row keeps the author of the one it follows.
      editedBy: record.current.systemChange === null ? author(record.current.createdBy) : null,
      editReason: record.current.systemChange,
      canManage: viewer !== undefined && canManageAgents(viewer, record),
      tools: toolsOf(record),
      skills: skillsOf(record),
      ...collectionsOf(record),
    })),
    canCreate: viewer !== undefined && canManageAgents(viewer),
  };
}

/** One agent as the caller sees it. */
export async function toAgentView(
  deps: Pick<Deps, "db" | "modelProviders"> &
    WithAgentTools &
    WithAgentSkills &
    WithAgentCollections &
    WithAgentCreators,
  auth: AuthContext,
  record: AgentRecord,
): Promise<AgentView> {
  const { agents } = await toAgentViews(deps, auth, [record]);
  const [view] = agents;
  if (!view) throw new Error("toAgentViews returned fewer agents than it received");
  return view;
}
