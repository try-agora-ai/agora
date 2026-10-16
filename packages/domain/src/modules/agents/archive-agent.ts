import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { holdAgentManager } from "../identity/index.ts";
import { canManageAgents } from "../policy/index.ts";
import { logAgentChange, logAgentRefusal } from "./agent-log.ts";
import type { AgentView } from "./agent-view.ts";
import {
  countActiveAgents,
  insertVersion,
  isAgentNameConflict,
  isAgentNameTaken,
  lockAgentRecord,
  setArchived,
  setCurrentVersion,
} from "./agents.repo.ts";
import { readWrittenAgent } from "./get-agent.ts";

type ArchiveError = { code: "agent_not_found" } | { code: "forbidden" };
type RestoreError = ArchiveError | { code: "agent_name_taken" };

type Changed = { version: number; activeAgents: number; renamed?: boolean } | "already";

/**
 * The creator, while still allowed, or an Owner archives the agent (#16). The row stays, marked archived
 * (ADR-0024), and nothing else changes: it stays in the Rooms it is in, and a run already under way ends normally.
 * It stops answering new mentions because #17 and #18 read the status. Archiving an archived agent changes nothing.
 */
export async function archiveAgent(
  deps: Pick<Deps, "db" | "clock" | "logger" | "modelProviders">,
  auth: AuthContext,
  agentId: string,
): Promise<Result<AgentView, ArchiveError>> {
  const now = deps.clock.now();
  const outcome = await deps.db.transaction(
    async (tx): Promise<{ ok: true; changed: Changed } | { ok: false; error: ArchiveError }> => {
      // ADR-0026, order of locks: the workspace row, where the authorization is read, before the agent's row.
      const actor = await holdAgentManager(tx, auth);
      const agent = await lockAgentRecord(tx, auth, agentId);
      if (!agent) return { ok: false, error: { code: "agent_not_found" } };
      if (!actor || !canManageAgents(actor, agent)) return { ok: false, error: { code: "forbidden" } };
      if (agent.status === "archived") return { ok: true, changed: "already" };
      await setArchived(tx, auth, agentId, now);
      return { ok: true, changed: { version: agent.current.number, activeAgents: await countActiveAgents(tx, auth) } };
    },
  );
  return finish(deps, auth, "archive", agentId, outcome);
}

/**
 * Brings an archived agent back to the Workspace tab, working again in the same Rooms (#16). Its name may have been
 * taken by another agent in the meantime: then `name` is the new one, saved as a new version in the same transaction.
 */
export async function restoreAgent(
  deps: Pick<Deps, "db" | "clock" | "logger" | "modelProviders">,
  auth: AuthContext,
  agentId: string,
  input: { name?: string },
): Promise<Result<AgentView, RestoreError>> {
  const now = deps.clock.now();
  let outcome: { ok: true; changed: Changed } | { ok: false; error: RestoreError };
  try {
    outcome = await deps.db.transaction(
      async (tx): Promise<{ ok: true; changed: Changed } | { ok: false; error: RestoreError }> => {
        const actor = await holdAgentManager(tx, auth);
        const agent = await lockAgentRecord(tx, auth, agentId);
        if (!agent) return { ok: false, error: { code: "agent_not_found" } };
        if (!actor || !canManageAgents(actor, agent)) return { ok: false, error: { code: "forbidden" } };
        if (agent.status === "active") return { ok: true, changed: "already" };
        const name = input.name ?? agent.name;
        if (await isAgentNameTaken(tx, auth, name, agentId)) return { ok: false, error: { code: "agent_name_taken" } };
        let version = agent.current.number;
        if (name !== agent.name) {
          const versionId = uuidv7(now);
          version += 1;
          const { description, instructions, model } = agent.current;
          const fields = { name, description, instructions, model };
          await insertVersion(tx, auth, { agentId, versionId, number: version, fields, now });
          await setCurrentVersion(tx, auth, agentId, { versionId, name });
        }
        await setArchived(tx, auth, agentId, null);
        const activeAgents = await countActiveAgents(tx, auth);
        return { ok: true, changed: { version, activeAgents, renamed: name !== agent.name } };
      },
    );
  } catch (error) {
    if (isAgentNameConflict(error)) return err({ code: "agent_name_taken" });
    throw error;
  }
  return finish(deps, auth, "restore", agentId, outcome);
}

async function finish<E extends { code: string }>(
  deps: Pick<Deps, "db" | "logger" | "modelProviders">,
  auth: AuthContext,
  action: "archive" | "restore",
  agentId: string,
  outcome: { ok: true; changed: Changed } | { ok: false; error: E },
): Promise<Result<AgentView, E>> {
  if (!outcome.ok) {
    if (outcome.error.code === "forbidden") logAgentRefusal(deps, auth, action, agentId);
    return outcome;
  }
  if (outcome.changed !== "already") logAgentChange(deps, auth, action, { agentId, ...outcome.changed });
  return ok(await readWrittenAgent(deps, auth, agentId));
}
