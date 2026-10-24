import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { canRetryRun, type RunRetryFacts } from "./can-retry-run.ts";

const ada: AuthContext = { userId: "ada", workspaceId: "w1", role: "member" };
const owner: AuthContext = { userId: "olga", workspaceId: "w1", role: "owner" };
const asMember = { role: "member", status: "active" } as const;
const asAdmin = { role: "admin", status: "active" } as const;

// fails if: someone other than who asked for the run or an active admin of the Room launches it again (#233: the
// same people who may dismiss its line)
it.each<{ name: string; actor: AuthContext; facts: RunRetryFacts; expected: boolean }>([
  { name: "who asked, a member", actor: ada, facts: { membership: asMember, requestedBy: "ada" }, expected: true },
  { name: "an admin who did not ask", actor: ada, facts: { membership: asAdmin, requestedBy: "bea" }, expected: true },
  {
    name: "a member who did not ask",
    actor: ada,
    facts: { membership: asMember, requestedBy: "bea" },
    expected: false,
  },
  {
    name: "who asked, now outside the Room",
    actor: ada,
    facts: { membership: null, requestedBy: "ada" },
    expected: false,
  },
  {
    name: "who asked, now suspended (#304)",
    actor: ada,
    facts: { membership: { role: "admin", status: "suspended" }, requestedBy: "ada" },
    expected: false,
  },
  { name: "an Owner who only reads", actor: owner, facts: { membership: null, requestedBy: "bea" }, expected: false },
  {
    name: "an Owner who is a member",
    actor: owner,
    facts: { membership: asMember, requestedBy: "bea" },
    expected: false,
  },
])("try again, $name: $expected", ({ actor, facts, expected }) => {
  expect(canRetryRun(actor, facts)).toBe(expected);
});
