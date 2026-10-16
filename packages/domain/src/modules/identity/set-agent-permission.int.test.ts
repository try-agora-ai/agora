import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { changeWorkspaceRole } from "./change-workspace-role.ts";
import { listMembers } from "./list-members.ts";
import { setAgentPermission } from "./set-agent-permission.ts";

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const grace = { subject: "google-grace", email: "grace@acme.test", name: "Grace" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };

async function canCreate(deps: ReturnType<typeof makeTestDeps>, owner: AuthContext) {
  const result = await listMembers(deps, owner);
  if (!result.ok) throw new Error(result.error.code);
  return Object.fromEntries(result.value.members.map((member) => [member.name, member.canCreateAgents]));
}

// fails if: allowing or stopping does not reach the member, or is not in the audit log
it("an Owner allows a member to create agents and then stops allowing it", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const member = await personIn(deps, owner.auth.workspaceId, grace, "member");
  expect(await canCreate(deps, owner.auth)).toEqual({ Ada: true, Grace: false });

  const allowed = await setAgentPermission(deps, owner.auth, { userId: member.auth.userId, allowed: true });
  expect(allowed.ok && allowed.value.canCreateAgents).toBe(true);
  expect(await canCreate(deps, owner.auth)).toEqual({ Ada: true, Grace: true });

  await setAgentPermission(deps, owner.auth, { userId: member.auth.userId, allowed: false });
  expect(await canCreate(deps, owner.auth)).toEqual({ Ada: true, Grace: false });
  expect(deps.logger.lines.filter((line) => line.msg === "audit").map((line) => line.action)).toEqual([
    "member.agents_allowed",
    "member.agents_disallowed",
  ]);
});

// fails if: a member changes the permission, their own or someone else's
it("a member gets forbidden changing their own permission or another person's, and nothing changes", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const member = await personIn(deps, owner.auth.workspaceId, grace, "member");

  const own = await setAgentPermission(deps, member.auth, { userId: member.auth.userId, allowed: true });
  const other = await setAgentPermission(deps, member.auth, { userId: owner.auth.userId, allowed: true });

  expect(own).toEqual({ ok: false, error: { code: "forbidden" } });
  expect(other).toEqual({ ok: false, error: { code: "forbidden" } });
  expect(await canCreate(deps, owner.auth)).toEqual({ Ada: true, Grace: false });
});

// fails if: demoting an Owner resets the permission they had as a member, or keeps the Owner's "always"
it("demoting an Owner keeps can_manage_agents as it was", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const allowedOne = await personIn(deps, owner.auth.workspaceId, grace, "member");
  const plainOne = await personIn(deps, owner.auth.workspaceId, { ...linus, email: "linus@acme.test" }, "owner");
  await setAgentPermission(deps, owner.auth, { userId: allowedOne.auth.userId, allowed: true });
  await changeWorkspaceRole(deps, owner.auth, { userId: allowedOne.auth.userId, role: "owner" });

  await changeWorkspaceRole(deps, owner.auth, { userId: allowedOne.auth.userId, role: "member" });
  await changeWorkspaceRole(deps, owner.auth, { userId: plainOne.auth.userId, role: "member" });

  expect(await canCreate(deps, owner.auth)).toEqual({ Ada: true, Grace: true, Linus: false });
});

// fails if: an Owner of another workspace changes a person of this one
it("an Owner of another workspace gets member_not_found", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const member = await personIn(deps, owner.auth.workspaceId, grace, "member");
  const outsider = await ownerOfNewWorkspace(deps, linus, "Globex");

  const result = await setAgentPermission(deps, outsider.auth, { userId: member.auth.userId, allowed: true });

  expect(result).toEqual({ ok: false, error: { code: "member_not_found" } });
  expect(await canCreate(deps, owner.auth)).toEqual({ Ada: true, Grace: false });
});
