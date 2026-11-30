/**
 * ADR-0132: the closed list of features the operator turns on per workspace, without a deploy. A new feature adds its
 * name here and to the check of `workspace_feature` in the same pull request.
 */
export const WORKSPACE_FEATURES = ["subscription_models", "operation_search"] as const;
export type WorkspaceFeature = (typeof WORKSPACE_FEATURES)[number];

/** The features the operator turned on for the workspace; a feature without its row is off. */
export type FeatureFacts = { enabledFeatures: readonly WorkspaceFeature[] };

/** Whether the workspace may use `feature`: only when the operator turned it on (#1071: subscription models). */
export function canUseFeature(facts: FeatureFacts, feature: WorkspaceFeature): boolean {
  return facts.enabledFeatures.includes(feature);
}
