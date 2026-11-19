import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { WorkspaceScope } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { type FeatureFacts, WORKSPACE_FEATURES, type WorkspaceFeature } from "../policy/index.ts";
import {
  deleteWorkspaceFeature,
  holdWorkspaceRow,
  insertWorkspaceFeature,
  listWorkspaceFeatures,
} from "./workspace-feature.repo.ts";

// ADR-0132: only the operator's command turns a feature on or off, for one workspace at a time. The log line names
// the workspace and the feature, never a person: the operator acts outside the product.

/** Turns `feature` on for the workspace; `changed` is `false` when it was already on. */
export async function enableWorkspaceFeature(
  deps: Pick<Deps, "db" | "clock" | "logger">,
  scope: WorkspaceScope,
  feature: WorkspaceFeature,
): Promise<Result<{ changed: boolean }, { code: "workspace_not_found" }>> {
  const changed = await deps.db.transaction(async (tx) => {
    if (!(await holdWorkspaceRow(tx, scope))) return undefined;
    return insertWorkspaceFeature(tx, scope, feature, deps.clock.now());
  });
  if (changed === undefined) return err({ code: "workspace_not_found" });
  if (changed) deps.logger.info("workspace feature enabled", logFields(scope, feature));
  return ok({ changed });
}

/** Turns `feature` off for the workspace; `changed` is `false` when it was already off. */
export async function disableWorkspaceFeature(
  deps: Pick<Deps, "db" | "logger">,
  scope: WorkspaceScope,
  feature: WorkspaceFeature,
): Promise<{ changed: boolean }> {
  const changed = await deleteWorkspaceFeature(deps.db, scope, feature);
  if (changed) deps.logger.info("workspace feature disabled", logFields(scope, feature));
  return { changed };
}

/** The facts `canUseFeature` decides on: the features turned on for the workspace. */
export async function findWorkspaceFeatures(deps: Pick<Deps, "db">, scope: WorkspaceScope): Promise<FeatureFacts> {
  return { enabledFeatures: await listWorkspaceFeatures(deps.db, scope) };
}

/** Whether `name` is a feature of the closed list (ADR-0132); the operator types it. */
export const isWorkspaceFeature = (name: string): name is WorkspaceFeature =>
  WORKSPACE_FEATURES.some((feature) => feature === name);

const logFields = (scope: WorkspaceScope, feature: WorkspaceFeature) => ({
  workspaceId: toPublicId("workspace", scope.workspaceId),
  feature,
});
