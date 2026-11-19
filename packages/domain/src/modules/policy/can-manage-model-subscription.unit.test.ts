import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { canManageModelSubscription } from "./can-manage-model-subscription.ts";
import type { WorkspaceFeature } from "./can-use-feature.ts";

const owner: AuthContext = { userId: "u1", workspaceId: "w1", role: "owner" };
const manager: AuthContext = { userId: "u2", workspaceId: "w1", role: "manager" };
const member: AuthContext = { userId: "u3", workspaceId: "w1", role: "member" };

// fails if: someone other than an Owner connects the workspace's subscription, or anyone does without the feature on
// (#1166, ADR-0132)
it.each<{ name: string; actor: AuthContext; enabled: WorkspaceFeature[]; expected: boolean }>([
  { name: "an Owner with the feature on", actor: owner, enabled: ["subscription_models"], expected: true },
  { name: "an Owner with the feature off", actor: owner, enabled: [], expected: false },
  { name: "a Manager with the feature on", actor: manager, enabled: ["subscription_models"], expected: false },
  { name: "a member with the feature on", actor: member, enabled: ["subscription_models"], expected: false },
])("$name: $expected", ({ actor, enabled, expected }) => {
  expect(canManageModelSubscription(actor, { enabledFeatures: enabled })).toBe(expected);
});
