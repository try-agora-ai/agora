import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { canDismissRun, type RunDismissFacts } from "./can-dismiss-run.ts";

const ada: AuthContext = { userId: "ada", workspaceId: "w1", role: "member" };
const owner: AuthContext = { userId: "olga", workspaceId: "w1", role: "owner" };
const asMember = { role: "member", status: "active" } as const;
const asAdmin = { role: "admin", status: "active" } as const;

// fails if: someone other than who asked for the run or an active admin of the Room dismisses its line for everyone
// (#20, founder's decision on #103)
it.each<{ name: string; actor: AuthContext; facts: RunDismissFacts; expected: boolean }>([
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
])("dismiss, $name: $expected", ({ actor, facts, expected }) => {
  expect(canDismissRun(actor, facts)).toBe(expected);
});
