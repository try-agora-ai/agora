import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { canStartDirectMessage } from "./can-start-direct-message.ts";

// ADR-0135: any active person of the workspace opens a direct message with another active person of the same workspace;
// never with themself, whose place to talk alone is the personal chat.

const ana: AuthContext = { userId: "u-ana", workspaceId: "w1", role: "member" };
const owner: AuthContext = { userId: "u-owner", workspaceId: "w1", role: "owner" };

// fails if: a direct message opens with oneself, or with someone who is not an active person of the caller's
// workspace, or stops opening between two of them, whatever their roles
it.each<{ name: string; actor: AuthContext; with: { userId: string; workspaceId: string | null }; expected: string }>([
  { name: "a member with another", actor: ana, with: { userId: "u-bea", workspaceId: "w1" }, expected: "allowed" },
  { name: "an Owner with a member", actor: owner, with: { userId: "u-ana", workspaceId: "w1" }, expected: "allowed" },
  { name: "a person with themself", actor: ana, with: { userId: "u-ana", workspaceId: "w1" }, expected: "self" },
  { name: "with another workspace", actor: ana, with: { userId: "u-lin", workspaceId: "w2" }, expected: "not_found" },
  { name: "with someone removed", actor: ana, with: { userId: "u-bea", workspaceId: null }, expected: "not_found" },
])("$name: $expected", ({ actor, with: other, expected }) => {
  expect(canStartDirectMessage(actor, other)).toBe(expected);
});
