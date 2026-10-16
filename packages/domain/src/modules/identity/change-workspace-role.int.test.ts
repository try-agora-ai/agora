import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { testWorker } from "../../testing/worker.ts";
import { changeWorkspaceRole } from "./change-workspace-role.ts";

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const grace = { subject: "google-grace", email: "grace@acme.test", name: "Grace" };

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

// fails if: two simultaneous demotions of the last two Owners both pass, leaving the workspace without an Owner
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
  expect(refusals).toEqual(Array.from({ length: 20 }, () => "last_owner"));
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
