import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { ownerEntry } from "./conversations.ts";

const person = (role: AuthContext["role"]): AuthContext => ({ workspaceId: "workspace", userId: "user", role });

// fails if: the owner of a conversation enters it without canJoin reading who they are, or with someone left out of the
// workspace let in (#14)
it.each([
  { role: "owner", inWorkspace: true, required: [], decision: { allowed: true } },
  { role: "member", inWorkspace: true, required: [], decision: { allowed: true } },
  { role: "owner", inWorkspace: true, required: ["collection"], decision: { allowed: true } },
  {
    role: "member",
    inWorkspace: true,
    required: ["collection"],
    decision: { allowed: false, reason: "missing_access", collectionIds: ["collection"] },
  },
  { role: "member", inWorkspace: false, required: [], decision: { allowed: false, reason: "not_in_workspace" } },
] as const)(
  "a $role, in the workspace: $inWorkspace, requiring $required",
  ({ role, inWorkspace, required, decision }) => {
    expect(ownerEntry(person(role), inWorkspace, required)).toEqual(decision);
  },
);
