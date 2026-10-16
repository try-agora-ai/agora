import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";

type AgentAction = "create" | "edit" | "archive" | "restore";

const PAST: Record<AgentAction, string> = {
  create: "agent created",
  edit: "agent edited",
  archive: "agent archived",
  restore: "agent restored",
};

/**
 * One line per change to the catalog (#16): the agent, its version, who changed it and how many agents of the
 * workspace are active after it, the source of that metric. Ids only: names, descriptions and instructions stay out.
 */
export function logAgentChange(
  deps: Pick<Deps, "logger">,
  auth: AuthContext,
  action: AgentAction,
  change: { agentId: string; version: number; activeAgents: number; renamed?: boolean },
): void {
  deps.logger.info(PAST[action], {
    agentId: toPublicId("agent", change.agentId),
    workspaceId: toPublicId("workspace", auth.workspaceId),
    actorId: toPublicId("user", auth.userId),
    version: change.version,
    activeAgents: change.activeAgents,
    ...(change.renamed === undefined ? {} : { renamed: change.renamed }),
  });
}

/** A change `canManageAgents` refused. */
export function logAgentRefusal(
  deps: Pick<Deps, "logger">,
  auth: AuthContext,
  action: AgentAction,
  agentId?: string,
): void {
  deps.logger.info("agent change refused", {
    action,
    reason: "forbidden",
    ...(agentId === undefined ? {} : { agentId: toPublicId("agent", agentId) }),
    workspaceId: toPublicId("workspace", auth.workspaceId),
    actorId: toPublicId("user", auth.userId),
  });
}
