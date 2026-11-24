import { expect, it } from "vitest";
import type { WorkspaceRole } from "../../platform/auth-context.ts";
import { canManageBilling, canSeeBilling } from "./can-see-billing.ts";

// fails if: anyone but an Owner sees or changes the workspace's billing, or an Owner is refused (ADR-0146)
it.each<{ name: string; role: WorkspaceRole | null; see: boolean; manage: boolean }>([
  { name: "an Owner", role: "owner", see: true, manage: true },
  { name: "a Manager", role: "manager", see: false, manage: false },
  { name: "a member", role: "member", see: false, manage: false },
  { name: "a person who left", role: null, see: false, manage: false },
])("$name: sees $see, manages $manage", ({ role, see, manage }) => {
  expect(canSeeBilling({ role })).toBe(see);
  expect(canManageBilling({ role })).toBe(manage);
});
