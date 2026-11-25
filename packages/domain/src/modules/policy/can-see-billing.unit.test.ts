import { expect, it } from "vitest";
import type { WorkspaceRole } from "../../platform/auth-context.ts";
import { canManageAgentCaps, canManageBilling, canSeeBilling } from "./can-see-billing.ts";

// fails if: a member sees Billing, someone but an Owner and a Manager sets an agent's caps, someone but an Owner pays or
// sees money, or an Owner is refused any of it (ADR-0146, #1378)
it.each<{ name: string; role: WorkspaceRole | null; see: boolean; caps: boolean; manage: boolean }>([
  { name: "an Owner", role: "owner", see: true, caps: true, manage: true },
  { name: "a Manager", role: "manager", see: true, caps: true, manage: false },
  { name: "a member", role: "member", see: false, caps: false, manage: false },
  { name: "a person who left", role: null, see: false, caps: false, manage: false },
])("$name: sees $see, sets caps $caps, manages payment $manage", ({ role, see, caps, manage }) => {
  expect(canSeeBilling({ role })).toBe(see);
  expect(canManageAgentCaps({ role })).toBe(caps);
  expect(canManageBilling({ role })).toBe(manage);
});
