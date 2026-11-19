import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { canSeeRuns } from "./can-see-runs.ts";

// fails if: a member of the workspace sees its Runs, what each run cost and who asked for it, or an Owner is refused
it.each<{ name: string; actor: AuthContext; expected: boolean }>([
  { name: "an Owner", actor: { userId: "u1", workspaceId: "w1", role: "owner" }, expected: true },
  { name: "a member", actor: { userId: "u2", workspaceId: "w1", role: "member" }, expected: false },
])("$name: $expected", ({ actor, expected }) => {
  expect(canSeeRuns(actor)).toBe(expected);
});

// fails if: an Owner's personal reply links to a workspace run detail which deliberately excludes it
it("personal run details are not available through the workspace's Runs", () => {
  expect(canSeeRuns({ userId: "owner", workspaceId: "ws", role: "owner" }, { kind: "personal" })).toBe(false);
});
