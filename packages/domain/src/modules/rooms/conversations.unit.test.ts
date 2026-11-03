import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { ownerAsEntering } from "./conversations.ts";

const auth: AuthContext = { workspaceId: "workspace", userId: "user", role: "member" };

// fails if: canJoin hears of a Collection grant the owner of a conversation does not hold, of a role other than theirs,
// or of a workspace they were not found in (#14)
it("the owner of a conversation enters with their role, no grants, and the workspace they were found in", () => {
  expect(ownerAsEntering(auth, true)).toEqual({
    workspaceId: "workspace",
    membership: null,
    access: { role: "member", grantedCollectionIds: [] },
  });
  expect(ownerAsEntering(auth, false).workspaceId).toBeNull();
});
