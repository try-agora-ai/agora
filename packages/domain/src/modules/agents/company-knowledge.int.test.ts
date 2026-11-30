import { expect, it } from "vitest";
import { makeTestDeps } from "../../testing/deps.ts";
import { ownerOfNewWorkspace } from "../../testing/people.ts";
import { ATLAS } from "../../testing/runs.ts";
import { createCollection, listCollections } from "../library/index.ts";
import { createAgent } from "./create-agent.ts";
import { editAgent } from "./edit-agent.ts";
import { getAgent } from "./get-agent.ts";

// #1409 (ADR-0170): every agent reads the workspace's Company by default; an Owner takes it out of one agent.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };

async function companyOf(deps: ReturnType<typeof makeTestDeps>, auth: Parameters<typeof listCollections>[1]) {
  const company = (await listCollections(deps, auth)).collections.find((one) => one.isCompany);
  if (!company) throw new Error("The workspace has no Company");
  return company.id;
}

// fails if: an agent created without Collections starts without the Company, takes another workspace's, or an Owner
// cannot take it out
it("an agent created without Collections reads its workspace's Company until an Owner takes it out", async () => {
  const deps = makeTestDeps();
  const acme = await ownerOfNewWorkspace(deps, ada);
  const globex = await ownerOfNewWorkspace(deps, linus, "Globex");
  const company = await companyOf(deps, acme.auth);

  const created = await createAgent(deps, acme.auth, ATLAS, { readsCompanyByDefault: true });
  if (!created.ok) throw new Error(created.error.code);
  expect(created.value.collections).toEqual([{ id: company, name: "Company" }]);

  const other = await createAgent(deps, globex.auth, ATLAS, { readsCompanyByDefault: true });
  if (!other.ok) throw new Error(other.error.code);
  expect(other.value.collections).toEqual([{ id: await companyOf(deps, globex.auth), name: "Company" }]);
  expect(other.value.collections[0]?.id).not.toBe(company);

  const edited = await editAgent(deps, acme.auth, created.value.id, { ...ATLAS, collectionIds: [] });
  expect(edited.ok && edited.value.collections).toEqual([]);
  expect((await getAgent(deps, acme.auth, created.value.id)).ok).toBe(true);
});

// fails if: an explicit choice of Collections is overridden by the Company, or a seed that did not ask gets it
it("an agent created with its own Collections, or none, or by a seed, keeps exactly that choice", async () => {
  const deps = makeTestDeps();
  const acme = await ownerOfNewWorkspace(deps, ada);
  const sales = await createCollection(deps, acme.auth, { name: "Sales", items: [] });
  if (!sales.ok) throw new Error(sales.error.code);

  const byDefault = { readsCompanyByDefault: true };
  const chosen = await createAgent(deps, acme.auth, { ...ATLAS, collectionIds: [sales.value.id] }, byDefault);
  expect(chosen.ok && chosen.value.collections).toEqual([{ id: sales.value.id, name: "Sales" }]);
  const none = await createAgent(deps, acme.auth, { ...ATLAS, name: "Nobody", collectionIds: [] }, byDefault);
  expect(none.ok && none.value.collections).toEqual([]);
  const seeded = await createAgent(deps, acme.auth, { ...ATLAS, name: "Seed" });
  expect(seeded.ok && seeded.value.collections).toEqual([]);
});
