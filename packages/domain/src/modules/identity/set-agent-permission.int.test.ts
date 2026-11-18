import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { setCreationRule } from "../../testing/governance.ts";
import { holdingWorkspace, startAndWait } from "../../testing/locks.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { changeWorkspaceRole } from "../library/index.ts";
import { removeFromWorkspace } from "../rooms/index.ts";
import { listMembers } from "./list-members.ts";
import { setAgentPermission } from "./set-agent-permission.ts";

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const grace = { subject: "google-grace", email: "grace@acme.test", name: "Grace" };
const alan = { subject: "google-alan", email: "alan@acme.test", name: "Alan" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };

/**
 * #1115: the per-person permission decides only under Owners only (and groups); a new workspace lets everyone create
 * agents, so these tests start from Owners only.
 */
async function ownersOnlyWorkspace(deps: ReturnType<typeof makeTestDeps>, account: typeof ada) {
  const owner = await ownerOfNewWorkspace(deps, account);
  await setCreationRule(deps, owner.auth, "agentCreation", "owners");
  return owner;
}

async function canCreate(deps: ReturnType<typeof makeTestDeps>, owner: AuthContext) {
  const result = await listMembers(deps, owner);
  if (!result.ok) throw new Error(result.error.code);
  return Object.fromEntries(result.value.members.map((member) => [member.name, member.canCreateAgents]));
}

// fails if: allowing or stopping does not reach the member, or is not in the audit log
it("an Owner allows a member to create agents and then stops allowing it", async () => {
  const deps = makeTestDeps();
  const owner = await ownersOnlyWorkspace(deps, ada);
  const member = await personIn(deps, owner.auth.workspaceId, grace, "member");
  expect(await canCreate(deps, owner.auth)).toEqual({ Ada: true, Grace: false });

  const allowed = await setAgentPermission(deps, owner.auth, { userId: member.auth.userId, allowed: true });
  expect(allowed.ok && allowed.value.canCreateAgents).toBe(true);
  expect(await canCreate(deps, owner.auth)).toEqual({ Ada: true, Grace: true });

  await setAgentPermission(deps, owner.auth, { userId: member.auth.userId, allowed: false });
  expect(await canCreate(deps, owner.auth)).toEqual({ Ada: true, Grace: false });
  expect(deps.logger.lines.filter((line) => line.msg === "audit").map((line) => line.action)).toEqual([
    "workspace.agent_creation_changed",
    "member.agents_allowed",
    "member.agents_disallowed",
  ]);
});

// fails if: a member changes the permission, their own or someone else's
it("a member gets forbidden changing their own permission or another person's, and nothing changes", async () => {
  const deps = makeTestDeps();
  const owner = await ownersOnlyWorkspace(deps, ada);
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
  const owner = await ownersOnlyWorkspace(deps, ada);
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
  const owner = await ownersOnlyWorkspace(deps, ada);
  const member = await personIn(deps, owner.auth.workspaceId, grace, "member");
  const outsider = await ownerOfNewWorkspace(deps, linus, "Globex");

  const result = await setAgentPermission(deps, outsider.auth, { userId: member.auth.userId, allowed: true });

  expect(result).toEqual({ ok: false, error: { code: "member_not_found" } });
  expect(await canCreate(deps, owner.auth)).toEqual({ Ada: true, Grace: false });
});

// fails if: allowing agents decides with the role the Owner had when the request started, so an Owner demoted while
// their change waits for the workspace still allows a member (#153)
it("an Owner demoted while allowing a member to create agents waits for the workspace gets forbidden, and nothing changes", async () => {
  const deps = makeTestDeps();
  const demoted = await ownersOnlyWorkspace(deps, ada);
  const demoter = await personIn(deps, demoted.auth.workspaceId, grace, "owner");
  const member = await personIn(deps, demoted.auth.workspaceId, alan, "member");

  // The barrier: a test connection holds the workspace row; the demotion queues at it first, the change second,
  // so the change takes the row after the demotion committed.
  const [demoting, allowing] = await holdingWorkspace(demoted.auth.workspaceId, async () => {
    const { pending: demoting } = await startAndWait(1, () =>
      changeWorkspaceRole(deps, demoter.auth, { userId: demoted.auth.userId, role: "member" }),
    );
    const { pending: allowing } = await startAndWait(2, () =>
      setAgentPermission(deps, demoted.auth, { userId: member.auth.userId, allowed: true }),
    );
    return [demoting, allowing];
  });

  expect((await demoting).ok).toBe(true);
  expect(await allowing).toEqual({ ok: false, error: { code: "forbidden" } });
  expect(await canCreate(deps, demoter.auth)).toEqual({ Ada: false, Grace: true, Alan: false });
});

// fails if: the role read after the lock includes the Owner's row marked removed (ADR-0024), so an Owner removed
// while their change waits for the workspace still allows a member (#153)
it("an Owner removed while allowing a member to create agents waits for the workspace gets forbidden, and nothing changes", async () => {
  const deps = makeTestDeps();
  const removed = await ownersOnlyWorkspace(deps, ada);
  const remover = await personIn(deps, removed.auth.workspaceId, grace, "owner");
  const member = await personIn(deps, removed.auth.workspaceId, alan, "member");

  // The barrier: a test connection holds the workspace row; the removal queues at it first, the change second,
  // so the change takes the row after the removal committed.
  const [removing, allowing] = await holdingWorkspace(removed.auth.workspaceId, async () => {
    const { pending: removing } = await startAndWait(1, () =>
      removeFromWorkspace(deps, remover.auth, { userId: removed.auth.userId }),
    );
    const { pending: allowing } = await startAndWait(2, () =>
      setAgentPermission(deps, removed.auth, { userId: member.auth.userId, allowed: true }),
    );
    return [removing, allowing];
  });

  expect(await removing).toEqual({ ok: true, value: null });
  expect(await allowing).toEqual({ ok: false, error: { code: "forbidden" } });
  expect(await canCreate(deps, remover.auth)).toEqual({ Grace: true, Alan: false });
});
