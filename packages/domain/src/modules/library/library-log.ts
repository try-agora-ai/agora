import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";

type CollectionAction = "create" | "rename" | "items" | "remove";

const PAST: Record<CollectionAction, string> = {
  create: "collection created",
  rename: "collection renamed",
  items: "collection items changed",
  remove: "collection removed",
};

/**
 * One line per change to a Collection (#245): which one, who changed it and how many items it has after it. Ids and
 * numbers only: the names of the Collection and of its items stay out (ADR-0014).
 */
export function logCollectionChange(
  deps: Pick<Deps, "logger">,
  auth: AuthContext,
  action: CollectionAction,
  change: { collectionId: string; items?: number },
): void {
  deps.logger.info(PAST[action], {
    collectionId: toPublicId("collection", change.collectionId),
    workspaceId: toPublicId("workspace", auth.workspaceId),
    actorId: toPublicId("user", auth.userId),
    ...(change.items === undefined ? {} : { items: change.items }),
  });
}

/**
 * One line when an Owner starts connecting a source, or reconnecting a Connection (#255), and one when they come back
 * from the provider (#247), by provider and outcome. Never the state, the code nor a token: they are secrets
 * (ADR-0014).
 */
export function logConnectionStep(
  deps: Pick<Deps, "logger">,
  auth: AuthContext,
  step: "started" | "returned" | "reconnect started" | "reconnect returned",
  facts: { provider?: string; outcome: string; connectionId?: string },
): void {
  deps.logger.info(`connection ${step}`, {
    workspaceId: toPublicId("workspace", auth.workspaceId),
    actorId: toPublicId("user", auth.userId),
    outcome: facts.outcome,
    ...(facts.provider === undefined ? {} : { provider: facts.provider }),
    ...(facts.connectionId === undefined ? {} : { connectionId: toPublicId("connection", facts.connectionId) }),
  });
}

type ToolAction = "create" | "replace token" | "reconnect" | "retire";

const TOOL_PAST: Record<ToolAction, string> = {
  create: "tool created",
  "replace token": "tool token replaced",
  reconnect: "tool reconnected",
  retire: "tool retired",
};

/**
 * #382: one line per Tool created, given a new token or retired: which one, who did it and how many operations its
 * server offers. Ids and a number only: never the token, the address nor the account (ADR-0014).
 */
export function logToolChange(
  deps: Pick<Deps, "logger">,
  auth: AuthContext,
  action: ToolAction,
  change: { toolId: string; operations?: number },
): void {
  deps.logger.info(TOOL_PAST[action], {
    toolId: toPublicId("tool", change.toolId),
    workspaceId: toPublicId("workspace", auth.workspaceId),
    actorId: toPublicId("user", auth.userId),
    ...(change.operations === undefined ? {} : { operations: change.operations }),
  });
}

type SkillAction = "create" | "edit" | "archive" | "restore";

const SKILL_PAST: Record<SkillAction, string> = {
  create: "skill created",
  edit: "skill edited",
  archive: "skill archived",
  restore: "skill restored",
};

/**
 * #644: one line per Skill created, edited, archived or restored: which one, who did it and its version. Ids and a
 * number only: never its name nor its instructions, which an Owner wrote (ADR-0014).
 */
export function logSkillChange(
  deps: Pick<Deps, "logger">,
  auth: AuthContext,
  action: SkillAction,
  change: { skillId: string; version: number },
): void {
  deps.logger.info(SKILL_PAST[action], {
    skillId: toPublicId("skill", change.skillId),
    workspaceId: toPublicId("workspace", auth.workspaceId),
    actorId: toPublicId("user", auth.userId),
    version: change.version,
  });
}
