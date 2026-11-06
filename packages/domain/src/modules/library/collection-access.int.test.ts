import { expect, it } from "vitest";
import { makeTestDeps } from "../../testing/deps.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { createCollection } from "./create-collection.ts";
import { getCollection } from "./get-collection.ts";
import { grantAccess } from "./grant-access.ts";
import { listCollections } from "./list-collections.ts";
import { revokeAccess } from "./revoke-access.ts";

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const grace = { subject: "google-grace", email: "grace@acme.test", name: "Grace" };

// fails if: a member without a grant lists or opens a Collection, or one with a grant does not, or a revoked grant
// keeps the access
it("a member without a grant gets 404; with a grant they list and open it; once revoked, 404 again", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const member = await personIn(deps, owner.auth.workspaceId, grace, "member");
  const notion = deps.libraryIndex.addDataSource(owner.auth.workspaceId, { name: "Notion", kind: "notion" });
  const created = await createCollection(deps, owner.auth, {
    name: "Sales playbook",
    items: [{ dataSourceId: notion }],
  });
  if (!created.ok) throw new Error(created.error.code);
  const collectionId = created.value.id;
  const notFound = { ok: false, error: { code: "collection_not_found" } };

  expect(await getCollection(deps, member.auth, collectionId)).toEqual(notFound);
  expect((await listCollections(deps, member.auth)).collections.map((c) => c.name)).toEqual(["Company"]);

  const granted = await grantAccess(deps, owner.auth, { collectionId, userId: member.auth.userId });
  expect(granted.ok).toBe(true);
  const opened = await getCollection(deps, member.auth, collectionId);
  expect(opened.ok && { name: opened.value.name, canManage: opened.value.canManage }).toEqual({
    name: "Sales playbook",
    canManage: false,
  });
  expect((await listCollections(deps, member.auth)).collections.map((c) => c.name)).toEqual([
    "Company",
    "Sales playbook",
  ]);

  expect((await revokeAccess(deps, owner.auth, { collectionId, userId: member.auth.userId })).ok).toBe(true);
  expect(await getCollection(deps, member.auth, collectionId)).toEqual(notFound);
  expect((await listCollections(deps, member.auth)).collections.map((c) => c.name)).toEqual(["Company"]);
});
