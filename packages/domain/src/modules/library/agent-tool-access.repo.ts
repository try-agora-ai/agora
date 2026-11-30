import { and, asc, eq, sql } from "drizzle-orm";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import { inWorkspace } from "../../platform/db/in-workspace.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { agent } from "../agents/index.ts";
import type { ToolAccessLevel } from "../policy/index.ts";
import { agentToolAccess } from "./library.schema.ts";

// ADR-0168: the only functions that touch `agent_tool_access`, each limited to the caller's workspace.

export type AgentToolAccessRecord = { agentId: string; toolId: string; level: ToolAccessLevel; grantedBy: string };

const asLevel = (value: string): ToolAccessLevel => {
  // agent_tool_access_level_check allows only these.
  if (value === "read_only" || value === "read_write" || value === "ask") return value;
  throw new Error(`An agent's access to a Tool has an unknown level: ${value}`);
};

const columns = {
  agentId: agentToolAccess.agentId,
  toolId: agentToolAccess.toolId,
  level: agentToolAccess.level,
  grantedBy: agentToolAccess.grantedBy,
};

/** The active agents of the workspace (not Metis, which is Agora's), by name: who a Tool can be given to. */
export async function listActiveAgents(
  db: Db | Tx,
  auth: AuthContext,
): Promise<Array<{ id: string; name: string; currentVersionId: string }>> {
  return db
    .select({ id: agent.id, name: agent.name, currentVersionId: agent.currentVersionId })
    .from(agent)
    .where(and(inWorkspace(agent.workspaceId, auth), eq(agent.status, "active"), eq(agent.origin, "workspace")))
    .orderBy(asc(sql`lower(${agent.name})`), asc(agent.id));
}

/** ADR-0168: the agents `agentIds` at "Read and write" on a Tool just connected, granted by the Owner who connected it. */
export async function insertReadWriteAccess(
  tx: Tx,
  auth: AuthContext,
  input: { agentIds: string[]; toolId: string; grantedBy: string; now: Date },
): Promise<void> {
  if (input.agentIds.length === 0) return;
  await tx
    .insert(agentToolAccess)
    .values(
      input.agentIds.map((agentId) => ({
        id: uuidv7(input.now),
        workspaceId: auth.workspaceId,
        agentId,
        toolId: input.toolId,
        level: "read_write",
        grantedBy: input.grantedBy,
        createdAt: input.now,
        updatedAt: input.now,
      })),
    )
    .onConflictDoNothing();
}

/** The levels set for the agent, or for the Tool; every one when neither is given. */
export async function listAgentToolAccess(
  db: Db | Tx,
  auth: AuthContext,
  filter: { agentId?: string; toolId?: string },
): Promise<AgentToolAccessRecord[]> {
  const rows = await db
    .select(columns)
    .from(agentToolAccess)
    .where(
      and(
        inWorkspace(agentToolAccess.workspaceId, auth),
        filter.agentId === undefined ? undefined : eq(agentToolAccess.agentId, filter.agentId),
        filter.toolId === undefined ? undefined : eq(agentToolAccess.toolId, filter.toolId),
      ),
    );
  return rows.map((row) => ({ ...row, level: asLevel(row.level) }));
}

/** Sets the agent's level on the Tool, by `grantedBy`, creating the row when the agent had none. */
export async function upsertAgentToolAccess(
  tx: Tx,
  auth: AuthContext,
  input: { agentId: string; toolId: string; level: ToolAccessLevel; grantedBy: string; now: Date },
): Promise<void> {
  await tx
    .insert(agentToolAccess)
    .values({
      id: uuidv7(input.now),
      workspaceId: auth.workspaceId,
      agentId: input.agentId,
      toolId: input.toolId,
      level: input.level,
      grantedBy: input.grantedBy,
      createdAt: input.now,
      updatedAt: input.now,
    })
    .onConflictDoUpdate({
      target: [agentToolAccess.agentId, agentToolAccess.toolId],
      set: { level: input.level, grantedBy: input.grantedBy, updatedAt: input.now },
      // The agent's row of another workspace is never changed.
      setWhere: inWorkspace(agentToolAccess.workspaceId, auth),
    });
}

/** The agent's level on the Tool, `undefined` when none was set (a Tool only its version chose is at `ask`). */
export async function findAgentToolAccess(
  db: Db | Tx,
  auth: AuthContext,
  input: { agentId: string; toolId: string },
): Promise<AgentToolAccessRecord | undefined> {
  const [found] = await listAgentToolAccess(db, auth, input);
  return found;
}

/**
 * ADR-0168: the agent's level on the Tool, its row held `FOR SHARE` until the transaction ends: a change of the level
 * waits for whoever decides on it. `undefined` when none was set.
 */
export async function holdAgentToolAccess(
  tx: Tx,
  auth: AuthContext,
  input: { agentId: string; toolId: string },
): Promise<AgentToolAccessRecord | undefined> {
  const [row] = await tx
    .select(columns)
    .from(agentToolAccess)
    .where(
      and(
        inWorkspace(agentToolAccess.workspaceId, auth),
        eq(agentToolAccess.agentId, input.agentId),
        eq(agentToolAccess.toolId, input.toolId),
      ),
    )
    .for("share");
  return row && { ...row, level: asLevel(row.level) };
}
