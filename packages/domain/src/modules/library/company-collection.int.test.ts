import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { directSignInOf, makeTestDeps } from "../../testing/deps.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { createWorkspace, removeMember } from "../identity/index.ts";
import { createCollection } from "./create-collection.ts";
import { createWorkspaceWithDefaultRoom } from "./create-workspace.ts";
import { getCollection } from "./get-collection.ts";
import { grantAccess } from "./grant-access.ts";
import { listCollections } from "./list-collections.ts";
import { listGrants } from "./list-grants.ts";
import { renameCollection } from "./rename-collection.ts";

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const grace = { subject: "google-grace", email: "grace@acme.test", name: "Grace" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };

// fails if: workspace creation omits Company, restricts it, duplicates it on retry, or leaks another workspace's Company
it("each new workspace starts with one open Company that a newly joined member can read", async () => {
  const deps = makeTestDeps();
  const acme = await ownerOfNewWorkspace(deps, ada);
  const globex = await ownerOfNewWorkspace(deps, linus, "Globex");
  const retry = await createWorkspaceWithDefaultRoom(deps, { user: { id: acme.auth.userId } }, { name: "Acme" });
  expect(retry).toEqual({ ok: false, error: { code: "already_in_workspace" } });
  const companies = (await listCollections(deps, acme.auth)).collections;
  expect(companies).toEqual([
    expect.objectContaining({
      name: "Company",
      description: "",
      audience: "open",
      items: [],
      canManage: true,
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
    }),
  ]);
  const company = companies[0];
  if (!company) throw new Error("Company was not created");
  expect(await listGrants(deps, acme.auth, company.id)).toEqual({ ok: true, value: [] });
  const member = await personIn(deps, acme.auth.workspaceId, grace, "member");
  expect((await listCollections(deps, member.auth)).collections.map(({ id }) => id)).toEqual([company.id]);
  expect(await getCollection(deps, member.auth, company.id)).toMatchObject({
    ok: true,
    value: { name: "Company", audience: "open", canManage: false },
  });
  const otherCompanies = (await listCollections(deps, globex.auth)).collections;
  expect(otherCompanies).toEqual([expect.objectContaining({ name: "Company", audience: "open" })]);
  expect(otherCompanies[0]?.id).not.toBe(company.id);
  expect(deps.logger.lines).toContainEqual(
    expect.objectContaining({
      msg: "default room created",
      workspaceId: `workspace_${acme.auth.workspaceId}`,
      roomId: expect.stringMatching(/^room_/),
    }),
  );
  expect(await getCollection(deps, globex.auth, company.id)).toEqual({
    ok: false,
    error: { code: "collection_not_found" },
  });
});

// fails if: the backfill omits older workspaces, duplicates Company on repetition, changes existing knowledge, or crosses workspaces
it("the backfill creates Company once in older workspaces and preserves an existing restricted Company", async () => {
  const deps = makeTestDeps();
  const acme = await legacyWorkspace(deps, ada);
  const globex = await legacyWorkspace(deps, linus);
  const untouched = await createCollection(deps, acme, { name: "Private", items: [], description: "Keep private" });
  const source = deps.libraryIndex.addDataSource(globex.workspaceId, { name: "Existing handbook", kind: "notion" });
  const existing = await createCollection(deps, globex, {
    name: "cOmPaNy",
    items: [{ dataSourceId: source }],
    description: "Existing knowledge",
  });
  if (!untouched.ok || !existing.ok) throw new Error("Cannot create legacy Collections");
  const { auth: existingReader } = await personIn(
    deps,
    globex.workspaceId,
    {
      subject: "google-bob",
      email: "bob@globex.test",
      name: "Bob",
    },
    "member",
  );
  expect((await grantAccess(deps, globex, { collectionId: existing.value.id, userId: existingReader.userId })).ok).toBe(
    true,
  );
  const before = await getCollection(deps, globex, existing.value.id);
  const grantsBefore = await listGrants(deps, globex, existing.value.id);
  const sql = readFileSync(new URL("../../../migrations/0055_company_collection.sql", import.meta.url), "utf8");
  await deps.db.$client.query(sql);
  await deps.db.$client.query(sql);
  expect((await listCollections(deps, acme)).collections.map(({ name, audience }) => ({ name, audience }))).toEqual([
    { name: "Company", audience: "open" },
    { name: "Private", audience: "restricted" },
  ]);
  const [migrated] = (await listCollections(deps, acme)).collections;
  if (!migrated) throw new Error("Company was not migrated");
  expect(migrated.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  expect(Number.parseInt(migrated.id.replaceAll("-", "").slice(0, 12), 16)).toBe(migrated.createdAt.getTime());
  expect((await listCollections(deps, globex)).collections.map(({ id }) => id)).toEqual([existing.value.id]);
  expect(await getCollection(deps, globex, existing.value.id)).toEqual(before);
  expect(await listGrants(deps, globex, existing.value.id)).toEqual(grantsBefore);
  expect(await getCollection(deps, existingReader, existing.value.id)).toMatchObject({
    ok: true,
    value: { audience: "restricted" },
  });
  const member = await personIn(deps, acme.workspaceId, grace, "member");
  const companies = (await listCollections(deps, member.auth)).collections;
  expect(companies).toEqual([expect.objectContaining({ name: "Company", audience: "open" })]);
  expect(await getCollection(deps, member.auth, existing.value.id)).toEqual({
    ok: false,
    error: { code: "collection_not_found" },
  });
});

async function legacyWorkspace(deps: ReturnType<typeof makeTestDeps>, account: typeof ada) {
  const { userId } = await directSignInOf(deps).createPerson(account);
  const result = await createWorkspace(deps, { user: { id: userId } }, { name: account.name }, async () => undefined);
  if (!result.ok) throw new Error(result.error.code);
  return { userId, workspaceId: result.value.workspace.id, role: "owner" as const };
}

// fails if: the default Company bypasses management policy, cannot delegate maintenance, or remains readable after leaving
it("the Owner describes Company and appoints a maintainer while a removed member cannot read it", async () => {
  const deps = makeTestDeps();
  const { auth: owner } = await ownerOfNewWorkspace(deps, ada);
  const { auth: member } = await personIn(deps, owner.workspaceId, grace, "member");
  const [company] = (await listCollections(deps, owner)).collections;
  if (!company) throw new Error("Company was not created");
  expect(await renameCollection(deps, member, company.id, "Company", "Unauthorized")).toEqual({
    ok: false,
    error: { code: "forbidden" },
  });
  expect(await renameCollection(deps, owner, company.id, "Company", "Shared company knowledge")).toEqual({
    ok: true,
    value: { renamed: true },
  });
  expect(
    (await grantAccess(deps, owner, { collectionId: company.id, userId: member.userId, role: "maintainer" })).ok,
  ).toBe(true);
  expect(await getCollection(deps, member, company.id)).toMatchObject({
    ok: true,
    value: { description: "Shared company knowledge", canManage: true },
  });
  expect(await listGrants(deps, owner, company.id)).toMatchObject({
    ok: true,
    value: [{ userId: member.userId, role: "maintainer" }],
  });
  expect((await removeMember(deps, owner, { userId: member.userId }, async () => undefined)).ok).toBe(true);
  expect(await getCollection(deps, member, company.id)).toEqual({
    ok: false,
    error: { code: "collection_not_found" },
  });
});
