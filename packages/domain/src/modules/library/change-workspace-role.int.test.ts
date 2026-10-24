import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { joinRoom } from "../../testing/join-room.ts";
import { holdingRoom, holdingWorkspace, startAndWait } from "../../testing/locks.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { testWorker } from "../../testing/worker.ts";
import { listMembers } from "../identity/index.ts";
import { createRoom, removeFromWorkspace } from "../rooms/index.ts";
import { changeWorkspaceRole } from "./change-workspace-role.ts";

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const grace = { subject: "google-grace", email: "grace@acme.test", name: "Grace" };
const alan = { subject: "google-alan", email: "alan@acme.test", name: "Alan" };

// fails if: the only Owner can demote themselves and leave the workspace without an Owner
it("demoting the only Owner is refused with last_owner, and they stay Owner", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);

  const result = await changeWorkspaceRole(deps, owner.auth, { userId: owner.auth.userId, role: "member" });

  expect(result).toEqual({ ok: false, error: { code: "last_owner" } });
  const again = await changeWorkspaceRole(deps, owner.auth, { userId: owner.auth.userId, role: "owner" });
  expect(again.ok && again.value.role).toBe("owner");
});

/**
 * A workspace with two Owners, written directly: twenty of them through the login would hit its rate limit, and
 * the race only needs who acts where.
 */
async function workspaceWithTwoOwners(index: number): Promise<[AuthContext, AuthContext]> {
  const { rows } = await testWorker().db.$client.query<{ workspace_id: string; first: string; second: string }>(
    `with ws as (
       insert into workspace (id, name, slug) values (gen_random_uuid(), $1, $1) returning id
     ), people as (
       insert into "user" (id, name, email) values
         (gen_random_uuid(), 'A', 'a' || $1 || '@ws.test'), (gen_random_uuid(), 'B', 'b' || $1 || '@ws.test')
       returning id
     ), members as (
       insert into workspace_member (id, workspace_id, user_id, role)
       select gen_random_uuid(), ws.id, people.id, 'owner' from ws, people returning workspace_id, user_id
     )
     select min(workspace_id::text) as workspace_id, min(user_id::text) as first, max(user_id::text) as second
     from members`,
    [`race-${index}`],
  );
  const row = rows[0];
  if (!row) throw new Error("no workspace was written");
  return [
    { userId: row.first, workspaceId: row.workspace_id, role: "owner" },
    { userId: row.second, workspaceId: row.workspace_id, role: "owner" },
  ];
}

// fails if: two simultaneous demotions of the last two Owners both pass, leaving the workspace without an Owner.
// The second to take the workspace row was demoted by the first, so it is refused as a member is (#153), before
// the database's last-Owner check is reached.
it("in 20 workspaces, the two Owners demoting each other at the same time leave exactly one Owner", async () => {
  const deps = makeTestDeps();
  const pairs = await Promise.all(Array.from({ length: 20 }, (_, index) => workspaceWithTwoOwners(index)));

  const results = await Promise.all(
    pairs.flatMap(([first, second]) => [
      changeWorkspaceRole(deps, first, { userId: second.userId, role: "member" }),
      changeWorkspaceRole(deps, second, { userId: first.userId, role: "member" }),
    ]),
  );

  const refusals = results.filter((result) => !result.ok).map((result) => !result.ok && result.error.code);
  expect(refusals).toEqual(Array.from({ length: 20 }, () => "forbidden"));
});

// fails if: a promoted member does not get the Owner's actions
it("an Owner promotes a member, who can then demote the first Owner", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const member = await personIn(deps, owner.auth.workspaceId, grace, "member");

  const promoted = await changeWorkspaceRole(deps, owner.auth, { userId: member.auth.userId, role: "owner" });
  const asOwner = { ...member.auth, role: "owner" as const };
  const demoted = await changeWorkspaceRole(deps, asOwner, { userId: owner.auth.userId, role: "member" });

  expect(promoted.ok && promoted.value.role).toBe("owner");
  expect(demoted.ok && demoted.value.role).toBe("member");
});

// fails if: demoting an Owner takes the person's row before the workspace row (the last-Owner trigger), while a
// removal takes the workspace row first, so the two deadlock and one ends in an internal error (review of #132)
it("an Owner removed while another demotes them: both answer from the domain, and no deadlock", async () => {
  const deps = makeTestDeps();
  const remover = await ownerOfNewWorkspace(deps, ada);
  const leaving = await personIn(deps, remover.auth.workspaceId, grace, "owner");
  const demoter = await personIn(deps, remover.auth.workspaceId, alan, "owner");
  const room = await createRoom(deps, remover.auth, { name: "Planning" });
  if (!room.ok) throw new Error(room.error.code);
  await joinRoom(deps, leaving.headers, room.value.id);

  // The removal waits at the person's Room holding the workspace row; the demotion of the same Owner starts then.
  const [removing, demoting] = await holdingRoom(room.value.id, async () => {
    const { pending: removing } = await startAndWait(1, () =>
      removeFromWorkspace(deps, remover.auth, { userId: leaving.auth.userId }),
    );
    const { pending: demoting } = await startAndWait(2, () =>
      changeWorkspaceRole(deps, demoter.auth, { userId: leaving.auth.userId, role: "member" }),
    );
    return [removing, demoting];
  });

  expect(await Promise.allSettled([removing, demoting])).toEqual([
    { status: "fulfilled", value: { ok: true, value: null } },
    { status: "fulfilled", value: { ok: false, error: { code: "member_not_found" } } },
  ]);
});

// fails if: the change of role decides with the role the Owner had when the request started, so an Owner demoted
// while their promotion of a member waits for the workspace still promotes them (#153)
it("an Owner demoted while their promotion of a member waits for the workspace gets forbidden, and nothing changes", async () => {
  const deps = makeTestDeps();
  const demoted = await ownerOfNewWorkspace(deps, ada);
  const demoter = await personIn(deps, demoted.auth.workspaceId, grace, "owner");
  const member = await personIn(deps, demoted.auth.workspaceId, alan, "member");

  // The barrier: a test connection holds the workspace row; the demotion queues at it first, the promotion second,
  // so the promotion takes the row after the demotion committed.
  const [demoting, promoting] = await holdingWorkspace(demoted.auth.workspaceId, async () => {
    const { pending: demoting } = await startAndWait(1, () =>
      changeWorkspaceRole(deps, demoter.auth, { userId: demoted.auth.userId, role: "member" }),
    );
    const { pending: promoting } = await startAndWait(2, () =>
      changeWorkspaceRole(deps, demoted.auth, { userId: member.auth.userId, role: "owner" }),
    );
    return [demoting, promoting];
  });

  expect((await demoting).ok).toBe(true);
  expect(await promoting).toEqual({ ok: false, error: { code: "forbidden" } });
  const members = await listMembers(deps, demoter.auth);
  expect(members.ok && members.value.members.map((person) => `${person.name}:${person.role}`)).toEqual([
    "Ada:member",
    "Grace:owner",
    "Alan:member",
  ]);
});

// fails if: the role read after the lock includes the Owner's row marked removed (ADR-0024), so an Owner removed
// while their promotion of a member waits for the workspace still promotes them (#153)
it("an Owner removed while their promotion of a member waits for the workspace gets forbidden, and nothing changes", async () => {
  const deps = makeTestDeps();
  const removed = await ownerOfNewWorkspace(deps, ada);
  const remover = await personIn(deps, removed.auth.workspaceId, grace, "owner");
  const member = await personIn(deps, removed.auth.workspaceId, alan, "member");

  // The barrier: a test connection holds the workspace row; the removal queues at it first, the promotion second,
  // so the promotion takes the row after the removal committed.
  const [removing, promoting] = await holdingWorkspace(removed.auth.workspaceId, async () => {
    const { pending: removing } = await startAndWait(1, () =>
      removeFromWorkspace(deps, remover.auth, { userId: removed.auth.userId }),
    );
    const { pending: promoting } = await startAndWait(2, () =>
      changeWorkspaceRole(deps, removed.auth, { userId: member.auth.userId, role: "owner" }),
    );
    return [removing, promoting];
  });

  expect(await removing).toEqual({ ok: true, value: null });
  expect(await promoting).toEqual({ ok: false, error: { code: "forbidden" } });
  const members = await listMembers(deps, remover.auth);
  expect(members.ok && members.value.members.map((person) => `${person.name}:${person.role}`)).toEqual([
    "Grace:owner",
    "Alan:member",
  ]);
});
