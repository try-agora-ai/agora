import type { AuthContext } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { err, ok, type Result } from "../../platform/result.ts";

/**
 * #384 (P8): the Tools of the agent versions, as the Library keeps them. The Library owns the Tools and depends on this
 * module through the Rooms, so it hands this in (`agentTools` of the Library) instead of being imported here.
 */
export type AgentTools = {
  /** The names of the active Tools of the caller's workspace among `toolIds`, by id. */
  activeToolNames(db: Db | Tx, auth: AuthContext, toolIds: string[]): Promise<Map<string, string>>;
  /** The Tools each version was given, retired ones included, by version. */
  versionToolIds(db: Db | Tx, auth: AuthContext, versionIds: string[]): Promise<Map<string, string[]>>;
  /** Gives the version written in `tx` its Tools; never changed afterwards. */
  giveVersionTools(
    tx: Tx,
    auth: AuthContext,
    input: { agentId: string; versionId: string; toolIds: string[]; now: Date },
  ): Promise<void>;
};

/** What the use cases that write or show an agent need of its Tools. */
export type WithAgentTools = { agentTools: AgentTools };

/**
 * The Tools a new version of an agent is written with, sorted. `requested` left out keeps the active ones of the version
 * it follows (`current`), so an editor that does not show the Tools does not take them away; given, each one must be an
 * active Tool of the caller's workspace, or the save is refused whole (`tool_not_found`). Choosing a Tool grants
 * nothing: a Room decides where it applies (ADR-0064).
 */
export async function versionTools(
  tx: Tx,
  agentTools: AgentTools,
  auth: AuthContext,
  requested: string[] | undefined,
  current: string[],
): Promise<Result<string[], { code: "tool_not_found" }>> {
  const wanted = [...new Set(requested ?? current)].sort();
  const active = await agentTools.activeToolNames(tx, auth, wanted);
  if (requested === undefined) return ok(wanted.filter((toolId) => active.has(toolId)));
  return wanted.every((toolId) => active.has(toolId)) ? ok(wanted) : err({ code: "tool_not_found" });
}

/** The Tools the version `versionId` was given, retired ones included. */
export async function toolsOfVersion(
  db: Db | Tx,
  agentTools: AgentTools,
  auth: AuthContext,
  versionId: string,
): Promise<string[]> {
  return (await agentTools.versionToolIds(db, auth, [versionId])).get(versionId) ?? [];
}

export const sameTools = (a: string[], b: string[]) => {
  const sorted = [...b].sort();
  return a.length === b.length && [...a].sort().every((toolId, index) => toolId === sorted[index]);
};
