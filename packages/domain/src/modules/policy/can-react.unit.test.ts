import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { canReact } from "./can-react.ts";

const actor: AuthContext = { userId: "person", workspaceId: "workspace", role: "owner" };
// fails if: a reader, removed member or suspended member reacts, or archiving leaves reactions enabled
it.each([
  { membership: null, archived: false, expected: false },
  { membership: { role: "member", status: "active" }, archived: false, expected: true },
  { membership: { role: "admin", status: "active" }, archived: false, expected: true },
  { membership: { role: "member", status: "suspended" }, archived: false, expected: false },
  { membership: { role: "admin", status: "active" }, archived: true, expected: false },
] as const)("reacting with $membership and archived=$archived: $expected", ({ membership, archived, expected }) => {
  expect(canReact(actor, { membership, archived })).toBe(expected);
});
