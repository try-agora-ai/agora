import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { canManageSecurity } from "./can-manage-security.ts";

// fails if: a Manager or a member reads or changes Security, or an Owner is refused (#997, ADR-0107)
it.each<{ name: string; actor: AuthContext; expected: boolean }>([
  { name: "an Owner", actor: { userId: "u1", workspaceId: "w1", role: "owner" }, expected: true },
  { name: "a Manager", actor: { userId: "u3", workspaceId: "w1", role: "manager" }, expected: false },
  { name: "a member", actor: { userId: "u2", workspaceId: "w1", role: "member" }, expected: false },
])("$name: $expected", ({ actor, expected }) => {
  expect(canManageSecurity(actor)).toBe(expected);
});
