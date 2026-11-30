import { expect, it } from "vitest";
import { canJoinInvitedWorkspace } from "./can-join-invited-workspace.ts";

// fails if: a person joins by an invite while already in a workspace, with an address the provider did not confirm, or
// without an open invite of that workspace; or is refused with all three in order (#1413, ADR-0173)
it.each<{
  name: string;
  inWorkspace: boolean;
  emailVerified: boolean;
  inviteOpen: boolean;
  expected: ReturnType<typeof canJoinInvitedWorkspace>;
}>([
  {
    name: "confirmed, without a workspace, invited",
    inWorkspace: false,
    emailVerified: true,
    inviteOpen: true,
    expected: undefined,
  },
  {
    name: "already in a workspace",
    inWorkspace: true,
    emailVerified: true,
    inviteOpen: true,
    expected: { code: "already_in_workspace" },
  },
  {
    name: "an address the provider did not confirm",
    inWorkspace: false,
    emailVerified: false,
    inviteOpen: true,
    expected: { code: "email_unverified" },
  },
  {
    name: "no open invite of that workspace: as if it did not exist",
    inWorkspace: false,
    emailVerified: true,
    inviteOpen: false,
    expected: { code: "workspace_not_found" },
  },
  {
    name: "unconfirmed and not invited: the address comes first, telling nothing of the workspace",
    inWorkspace: false,
    emailVerified: false,
    inviteOpen: false,
    expected: { code: "email_unverified" },
  },
])("$name", ({ inWorkspace, emailVerified, inviteOpen, expected }) => {
  expect(canJoinInvitedWorkspace({ inWorkspace, emailVerified, inviteOpen })).toEqual(expected);
});
