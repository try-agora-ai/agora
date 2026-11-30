import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { giveToolToActiveAgents } from "../agents/index.ts";
import { findActiveRole, holdActiveRole } from "../identity/index.ts";
import { canManageTools, type ToolAccessLevel } from "../policy/index.ts";
import { agentCollections } from "./agent-collections.ts";
import { agentSkills } from "./agent-skills.ts";
import {
  findAgentToolAccess,
  holdAgentToolAccess,
  insertReadWriteAccess,
  listActiveAgents,
  listAgentToolAccess,
  upsertAgentToolAccess,
} from "./agent-tool-access.repo.ts";
import { agentTools } from "./agent-tools.ts";
import {
  findToolRecord,
  holdOperationRevision,
  listToolOperationRecords,
  listToolRecords,
  listVersionToolIds,
  lockToolRecord,
  type ToolAccess,
} from "./tools.repo.ts";

// ADR-0168: an agent's access level on each Tool, which an Owner sets on the Tool's page and in the agent's editor.

/** An agent and a Tool with the agent's level on it; `null` when the Tool is not the agent's at all. */
export type AgentToolAccessView = {
  agent: { id: string; name: string };
  tool: { id: string; name: string };
  level: ToolAccessLevel | null;
};

/**
 * The levels of the active agents on the active Tools, for an Owner (who alone manages the Tools, P5), narrowed to
 * one agent or one Tool: for a Tool the agent's current version has, the row's level, else `ask` (the behaviour before
 * ADR-0168); `null` for a Tool it does not have.
 */
export async function listToolAccessLevels(
  deps: Pick<Deps, "db">,
  auth: AuthContext,
  filter: { agentId: string } | { toolId: string },
): Promise<Result<AgentToolAccessView[], { code: "not_found" }>> {
  const role = await findActiveRole(deps.db, auth, auth.userId);
  if (!role || !canManageTools({ role })) return err({ code: "not_found" });
  const agents = (await listActiveAgents(deps.db, auth)).filter(
    (each) => !("agentId" in filter) || each.id === filter.agentId,
  );
  const tools = (await listToolRecords(deps.db, auth)).filter(
    (each) => !("toolId" in filter) || each.id === filter.toolId,
  );
  if (agents.length === 0 || tools.length === 0) {
    // An agent or a Tool of another workspace, archived or retired, is not found, as one that does not exist.
    return ("agentId" in filter && agents.length === 0) || ("toolId" in filter && tools.length === 0)
      ? err({ code: "not_found" })
      : ok([]);
  }
  const rows = await listAgentToolAccess(deps.db, auth, filter);
  const levels = new Map(rows.map((row) => [`${row.agentId}:${row.toolId}`, row.level]));
  const chosen = await listVersionToolIds(
    deps.db,
    auth,
    agents.map((each) => each.currentVersionId),
  );
  return ok(
    agents.flatMap((each) =>
      tools.map((record) => ({
        agent: { id: each.id, name: each.name },
        tool: { id: record.id, name: record.name },
        // A row left behind by a Tool the agent's editor took away does not give it back.
        level: (chosen.get(each.currentVersionId) ?? []).includes(record.id)
          ? (levels.get(`${each.id}:${record.id}`) ?? ("ask" as const))
          : null,
      })),
    ),
  );
}

/**
 * An Owner sets an agent's level on a Tool its current version has, in their own name: a write that runs without
 * approval at "Read and write" is decided as theirs (ADR-0168). Giving or taking the Tool is the agent's editor's.
 */
export async function setAgentToolAccess(
  deps: Pick<Deps, "db" | "clock">,
  auth: AuthContext,
  input: { agentId: string; toolId: string; level: ToolAccessLevel },
): Promise<Result<void, { code: "not_found" }>> {
  return deps.db.transaction(async (tx) => {
    const role = await holdActiveRole(tx, auth, auth.userId);
    if (!role || !canManageTools({ role })) return err({ code: "not_found" as const });
    const record = await lockToolRecord(tx, auth, input.toolId);
    if (!record) return err({ code: "not_found" as const });
    const target = (await listActiveAgents(tx, auth)).find((each) => each.id === input.agentId);
    if (!target) return err({ code: "not_found" as const });
    const chosen = await listVersionToolIds(tx, auth, [target.currentVersionId]);
    if (!(chosen.get(target.currentVersionId) ?? []).includes(record.id)) return err({ code: "not_found" as const });
    await upsertAgentToolAccess(tx, auth, { ...input, grantedBy: auth.userId, now: deps.clock.now() });
    return ok(undefined);
  });
}

/**
 * ADR-0168: what decides whether the agent's write of `operation` on the Tool runs without approval, read inside the
 * caller's transaction: the agent's level and who set it, the operation's class and the Tool's account mode.
 * `undefined` when the agent has no level set, or the Tool or its operation are gone.
 */
export async function findWriteLevel(
  tx: Tx,
  auth: AuthContext,
  input: { agentId: string; toolId: string; operation: string },
): Promise<
  { level: ToolAccessLevel; grantedBy: string; access: ToolAccess; accountMode: "shared" | "personal" } | undefined
> {
  const granted = await findAgentToolAccess(tx, auth, input);
  if (!granted) return undefined;
  const record = await findToolRecord(tx, auth, input.toolId);
  if (!record) return undefined;
  const operation = (await listToolOperationRecords(tx, auth, [input.toolId])).find(
    (each) => each.name === input.operation,
  );
  if (!operation) return undefined;
  return {
    level: granted.level,
    grantedBy: granted.grantedBy,
    access: operation.access,
    accountMode: record.accountMode,
  };
}

/**
 * ADR-0168: a Tool just connected, in the transaction that created it, is every active agent's (a new version of each)
 * at "Read and write", in the name of the Owner who connected it; the Owner narrows it after.
 */
export async function giveNewToolToAgents(
  tx: Tx,
  auth: AuthContext,
  input: { toolId: string; now: Date },
): Promise<void> {
  const agentIds = await giveToolToActiveAgents(tx, { agentTools, agentSkills, agentCollections }, auth, input);
  await insertReadWriteAccess(tx, auth, { ...input, agentIds, grantedBy: auth.userId });
}

/** ADR-0168: how the active operation `operation` of the Tool is classified now; `undefined` when it is gone. */
export async function findOperationAccess(
  db: Db | Tx,
  auth: AuthContext,
  input: { toolId: string; operation: string },
): Promise<ToolAccess | undefined> {
  const operations = await listToolOperationRecords(db, auth, [input.toolId]);
  return operations.find((each) => each.name === input.operation)?.access;
}

/** ADR-0168: the agent's level on the Tool now: the one set, else `ask`, as a Tool only its version chose. */
export async function findAgentLevel(
  db: Db | Tx,
  auth: AuthContext,
  input: { agentId: string; toolId: string },
): Promise<ToolAccessLevel> {
  return (await findAgentToolAccess(db, auth, input))?.level ?? "ask";
}

/**
 * ADR-0168: what an approval by rule or by level rests on, held until the transaction ends, for the execution to
 * decide on it as it stands: the operation's row first (`FOR SHARE`, so a correction of its class or a new revision
 * waits), its class read under that lock, then the agent's level (`FOR SHARE`). `undefined` when the operation is gone.
 */
export async function holdApprovalGround(
  tx: Tx,
  auth: AuthContext,
  input: { agentId: string; toolId: string; operation: string },
): Promise<
  | {
      revisionId: string;
      access: ToolAccess;
      level: { level: ToolAccessLevel; grantedBy: string } | undefined;
      accountMode: "shared" | "personal";
    }
  | undefined
> {
  const revisionId = await holdOperationRevision(tx, auth, input.toolId, input.operation);
  if (revisionId === undefined) return undefined;
  const access = await findOperationAccess(tx, auth, input);
  const record = await findToolRecord(tx, auth, input.toolId);
  if (access === undefined || !record) return undefined;
  const granted = await holdAgentToolAccess(tx, auth, input);
  return {
    revisionId,
    access,
    level: granted && { level: granted.level, grantedBy: granted.grantedBy },
    accountMode: record.accountMode,
  };
}
