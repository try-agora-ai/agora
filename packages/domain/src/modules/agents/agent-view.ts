import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { findAgentManager, findPeopleNames } from "../identity/index.ts";
import { canManageAgents } from "../policy/index.ts";
import type { WithAgentTools } from "./agent-tools.ts";
import type { AgentRecord } from "./agents.repo.ts";
import { listSupportedModels } from "./models.ts";

type Author = { id: string; name: string | null };

/** An agent as the person asking sees it in the catalog. */
export type AgentView = {
  id: string;
  name: string;
  description: string;
  instructions: string;
  model: { id: string; name: string };
  version: number;
  archived: boolean;
  createdBy: Author;
  editedBy: Author;
  canManage: boolean;
  /** #384: the active Tools of its current version, by name; one retired since is no longer shown. */
  tools: Array<{ id: string; name: string }>;
};

/** Turns agents of the caller's workspace into what the caller sees, with who may change each. */
export async function toAgentViews(
  deps: Pick<Deps, "db" | "modelProviders"> & WithAgentTools,
  auth: AuthContext,
  records: AgentRecord[],
): Promise<{ agents: AgentView[]; canCreate: boolean }> {
  const authors = [...new Set(records.flatMap((record) => [record.createdBy, record.current.createdBy]))];
  const [viewer, names, models] = await Promise.all([
    findAgentManager(deps.db, auth),
    findPeopleNames(deps.db, auth, authors),
    listSupportedModels(deps, auth),
  ]);
  const modelNames = new Map(models.map((model) => [model.id, model.name]));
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
  // A person who left the workspace keeps their id on the agents they created; the name is no longer shown.
  const author = (id: string): Author => ({ id, name: names.get(id) ?? null });
  return {
    agents: records.map((record) => ({
      id: record.id,
      name: record.name,
      description: record.current.description,
      instructions: record.current.instructions,
      model: { id: record.current.model, name: modelNames.get(record.current.model) ?? record.current.model },
      version: record.current.number,
      archived: record.status === "archived",
      createdBy: author(record.createdBy),
      editedBy: author(record.current.createdBy),
      canManage: viewer !== undefined && canManageAgents(viewer, record),
      tools: toolsOf(record),
    })),
    canCreate: viewer !== undefined && canManageAgents(viewer),
  };
}

/** One agent as the caller sees it. */
export async function toAgentView(
  deps: Pick<Deps, "db" | "modelProviders"> & WithAgentTools,
  auth: AuthContext,
  record: AgentRecord,
): Promise<AgentView> {
  const { agents } = await toAgentViews(deps, auth, [record]);
  const [view] = agents;
  if (!view) throw new Error("toAgentViews returned fewer agents than it received");
  return view;
}
