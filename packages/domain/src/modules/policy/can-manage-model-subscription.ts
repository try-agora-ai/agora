import type { AuthContext } from "../../platform/auth-context.ts";
import { canManageModels } from "./can-manage-models.ts";
import { canUseFeature, type FeatureFacts } from "./can-use-feature.ts";

/**
 * #1166: whether the person connects, sees and disconnects the workspace's ChatGPT subscription in Manage → Models:
 * whoever chooses the workspace's models, and only once the operator turned `subscription_models` on (ADR-0132).
 */
export function canManageModelSubscription(actor: AuthContext, facts: FeatureFacts): boolean {
  return canManageModels(actor) && canUseFeature(facts, "subscription_models");
}
