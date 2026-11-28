import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { makeTestDeps } from "../../testing/deps.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { createCollection } from "./create-collection.ts";
import { getCollection } from "./get-collection.ts";
import { listCollectionGroups } from "./group-grants.ts";
import { addGroupMember, createGroup } from "./groups.ts";
import { listCollections } from "./list-collections.ts";

// #1409: a Collection restricted to a group is created in one step; who is outside the group does not see it.

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const grace = { subject: "google-grace", email: "grace@acme.test", name: "Grace" };
const alan = { subject: "google-alan", email: "alan@acme.test", name: "Alan" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };

async function groupWith(deps: TestDeps, auth: Parameters<typeof createGroup>[1], name: string, userIds: string[]) {
  const group = await createGroup(deps, auth, { name });
  if (!group.ok) throw new Error(group.error.code);
  for (const userId of userIds) {
    const added = await addGroupMember(deps, auth, { groupId: group.value.id, userId });
    if (!added.ok) throw new Error(added.error.code);
  }
  return group.value.id;
}

// fails if: the groups of the creation are not granted, a member outside them reads the Collection, or it is open
it("a Collection created restricted to a group is read by the group's people and is not found by anyone else", async () => {
  const deps = makeTestDeps();
  const acme = await ownerOfNewWorkspace(deps, ada);
  const seller = await personIn(deps, acme.auth.workspaceId, grace, "member");
  const outsider = await personIn(deps, acme.auth.workspaceId, alan, "member");
  const sales = await groupWith(deps, acme.auth, "Sales", [seller.auth.userId]);

  const created = await createCollection(deps, acme.auth, {
    name: "Sales playbook",
    items: [],
    audience: "restricted",
    groupIds: [sales],
  });
  if (!created.ok) throw new Error(created.error.code);
  expect(created.value.audience).toBe("restricted");

  expect(await listCollectionGroups(deps, acme.auth, created.value.id)).toMatchObject({
    ok: true,
    value: { grants: [{ groupId: sales, name: "Sales", role: "reader", memberCount: 1 }] },
  });
  expect(await getCollection(deps, seller.auth, created.value.id)).toMatchObject({
    ok: true,
    value: { name: "Sales playbook" },
  });
  expect(await getCollection(deps, outsider.auth, created.value.id)).toEqual({
    ok: false,
    error: { code: "collection_not_found" },
  });
  expect((await listCollections(deps, outsider.auth)).collections.map((one) => one.name)).toEqual(["Company"]);
});

// fails if: a group of another workspace, or one that does not exist, is granted, or the Collection is left behind
it("a group of another workspace or an unknown one refuses the creation whole", async () => {
  const deps = makeTestDeps();
  const acme = await ownerOfNewWorkspace(deps, ada);
  const globex = await ownerOfNewWorkspace(deps, linus, "Globex");
  const theirs = await groupWith(deps, globex.auth, "Sales", []);

  for (const groupId of [theirs, randomUUID()]) {
    const created = await createCollection(deps, acme.auth, {
      name: "Sales playbook",
      items: [],
      audience: "restricted",
      groupIds: [groupId],
    });
    expect(created).toEqual({ ok: false, error: { code: "group_not_found" } });
  }
  expect((await listCollections(deps, acme.auth)).collections.map((one) => one.name)).toEqual(["Company"]);
});
