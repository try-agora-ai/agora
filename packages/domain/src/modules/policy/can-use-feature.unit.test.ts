import { expect, it } from "vitest";
import { canUseFeature, type WorkspaceFeature } from "./can-use-feature.ts";

// fails if: a workspace uses a feature the operator did not turn on for it, or one turned on is refused (ADR-0132)
it.each<{ name: string; enabled: WorkspaceFeature[]; expected: boolean }>([
  { name: "no feature turned on", enabled: [], expected: false },
  { name: "subscription models turned on", enabled: ["subscription_models"], expected: true },
])("$name: $expected", ({ enabled, expected }) => {
  expect(canUseFeature({ enabledFeatures: enabled }, "subscription_models")).toBe(expected);
});
