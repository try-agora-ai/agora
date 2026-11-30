import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { directSignInOf, makeTestDeps } from "../../testing/deps.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { ATLAS } from "../../testing/runs.ts";
import { archiveAgent, createAgent, ensureMetis, findAgentRecord, getAgent } from "../agents/index.ts";
import { createWorkspace } from "../identity/index.ts";
import { addRoomAgent, createRoom } from "../rooms/index.ts";
import { createCollection } from "./create-collection.ts";
import { getCollection } from "./get-collection.ts";
import { grantAccess } from "./grant-access.ts";
import { listCollections } from "./list-collections.ts";
import { listRoomCollections } from "./list-room-collections.ts";

// #1409 (ADR-0170): migration 0121 gives every workspace its Company and every active agent the Company, in a version
// of its own, and brings it into the agent's Rooms.

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };
const grace = { subject: "google-grace", email: "grace@initech.test", name: "Grace" };
const bea = { subject: "google-bea", email: "bea@initech.test", name: "Bea" };
const gavin = { subject: "google-gavin", email: "gavin@hooli.test", name: "Gavin" };
const MIGRATION = readFileSync(
  new URL("../../../migrations/0121_company_for_every_agent.sql", import.meta.url),
  "utf8",
);

/** Runs the migration on a connection of its own and returns what it said. */
async function migrate(deps: TestDeps): Promise<string[]> {
  const client = await deps.db.$client.connect();
  const notices: string[] = [];
  client.on("notice", (notice) => notices.push(notice.message ?? ""));
  try {
    await client.query(MIGRATION);
  } finally {
    client.release();
  }
  return notices;
}

/** A workspace made before #909: no Company. */
async function legacyWorkspace(deps: TestDeps, account: typeof ada): Promise<AuthContext> {
  const { userId } = await directSignInOf(deps).createPerson(account);
  const result = await createWorkspace(deps, { user: { id: userId } }, { name: account.name }, async () => undefined);
  if (!result.ok) throw new Error(result.error.code);
  return { userId, workspaceId: result.value.workspace.id, role: "owner" };
}

async function agentIn(deps: TestDeps, auth: AuthContext, input: Parameters<typeof createAgent>[2]) {
  const created = await createAgent(deps, auth, input);
  if (!created.ok) throw new Error(created.error.code);
  return created.value.id;
}

async function currentVersionOf(deps: TestDeps, auth: AuthContext, agentId: string) {
  const record = await findAgentRecord(deps.db, auth, agentId);
  if (!record) throw new Error("The agent was not found");
  return record.current.id;
}

async function knowledgeOf(deps: TestDeps, auth: AuthContext, agentId: string) {
  const agent = await getAgent(deps, auth, agentId);
  if (!agent.ok) throw new Error(agent.error.code);
  const { version, editedBy, editReason, collections } = agent.value;
  return { version, editedBy, editReason, collections: collections.map((one) => one.name) };
}

// fails if: an agent without the Company keeps lacking it, its Room does not get it, its earlier version changes, an
// older workspace stays without its Company, a Collection called "Company" becomes it or loses its access, an archived
// agent or Metis changes, the version names a reason the API before it does not know, or a second run writes again
it("every workspace gets its Company and every active agent reads it, once, in its Rooms too", async () => {
  const deps = makeTestDeps();
  const acme = await ownerOfNewWorkspace(deps, ada);
  const sales = await createCollection(deps, acme.auth, { name: "Sales", items: [] });
  if (!sales.ok) throw new Error(sales.error.code);
  const atlas = await agentIn(deps, acme.auth, { ...ATLAS, collectionIds: [sales.value.id] });
  const before = await currentVersionOf(deps, acme.auth, atlas);
  const metis = await ensureMetis(deps, acme.auth);
  if (!metis.ok) throw new Error(metis.error.code);
  const metisBefore = metis.value.current.id;
  const archived = await agentIn(deps, acme.auth, { ...ATLAS, name: "Old" });
  expect((await archiveAgent(deps, acme.auth, archived)).ok).toBe(true);
  const room = await createRoom(deps, acme.auth, { name: "Deals" });
  if (!room.ok) throw new Error(room.error.code);
  const added = await addRoomAgent(deps, acme.auth, { roomId: room.value.id, eventId: randomUUID(), agentId: atlas });
  expect(added.ok).toBe(true);

  const globex = await legacyWorkspace(deps, linus);
  const scout = await agentIn(deps, globex, { ...ATLAS, name: "Scout" });

  const initech = await legacyWorkspace(deps, grace);
  const named = await createCollection(deps, initech, { name: "Company", items: [] });
  if (!named.ok) throw new Error(named.error.code);
  const { auth: readerAuth } = await personIn(deps, initech.workspaceId, bea, "member");
  expect((await grantAccess(deps, initech, { collectionId: named.value.id, userId: readerAuth.userId })).ok).toBe(true);
  const clerk = await agentIn(deps, initech, { ...ATLAS, name: "Clerk" });

  // Both names taken: the renamed one is told apart by its id.
  const hooli = await legacyWorkspace(deps, gavin);
  const both = await createCollection(deps, hooli, { name: "Company", items: [] });
  const taken = await createCollection(deps, hooli, { name: "Company (restricted)", items: [] });
  if (!both.ok || !taken.ok) throw new Error("Cannot create the legacy Collections");

  const notices = await migrate(deps);
  expect(notices).toContain("Collections called Company renamed: 2");
  expect(notices).toContain("workspaces without a Company: 0");
  expect(notices).toContain(`agents given the Company: workspace=workspace_${acme.auth.workspaceId} agents=1`);
  expect(notices).toContain(`agents given the Company: workspace=workspace_${globex.workspaceId} agents=1`);
  expect(notices).toContain(`agents given the Company: workspace=workspace_${initech.workspaceId} agents=1`);

  expect(await knowledgeOf(deps, acme.auth, atlas)).toEqual({
    version: 2,
    editedBy: { id: acme.auth.userId, name: "Ada" },
    editReason: null,
    collections: ["Company", "Sales"],
  });
  expect(await deps.agentCollections.versionCollectionIds(deps.db, acme.auth, [before])).toEqual(
    new Map([[before, [sales.value.id]]]),
  );
  expect(await currentVersionOf(deps, acme.auth, metis.value.id)).toBe(metisBefore);
  const inRoom = await listRoomCollections(deps, acme.auth, room.value.id);
  expect(inRoom.ok && inRoom.value.map((one) => one.name).sort()).toEqual(["Company", "Sales"]);
  expect(await knowledgeOf(deps, acme.auth, archived)).toMatchObject({ version: 1, collections: [] });

  const globexCollections = (await listCollections(deps, globex)).collections;
  expect(globexCollections.map(({ name, audience, isCompany }) => ({ name, audience, isCompany }))).toEqual([
    { name: "Company", audience: "open", isCompany: true },
  ]);
  expect(await knowledgeOf(deps, globex, scout)).toMatchObject({ version: 2, collections: ["Company"] });

  const initechCollections = (await listCollections(deps, initech)).collections;
  expect(initechCollections.map(({ id, name, audience, isCompany }) => ({ id, name, audience, isCompany }))).toEqual([
    { id: expect.any(String), name: "Company", audience: "open", isCompany: true },
    { id: named.value.id, name: "Company (restricted)", audience: "restricted", isCompany: false },
  ]);
  expect((await getCollection(deps, readerAuth, named.value.id)).ok).toBe(true);
  const hooliCollections = (await listCollections(deps, hooli)).collections;
  expect(hooliCollections.map(({ id, name, isCompany }) => ({ id, name, isCompany }))).toEqual([
    { id: expect.any(String), name: "Company", isCompany: true },
    { id: taken.value.id, name: "Company (restricted)", isCompany: false },
    { id: both.value.id, name: `Company (restricted ${both.value.id.slice(0, 8)})`, isCompany: false },
  ]);
  expect(await knowledgeOf(deps, initech, clerk)).toMatchObject({ version: 2, collections: ["Company"] });

  expect(await migrate(deps)).toEqual(["Collections called Company renamed: 0", "workspaces without a Company: 0"]);
  expect(await knowledgeOf(deps, acme.auth, atlas)).toMatchObject({ version: 2 });
  const again = await listRoomCollections(deps, acme.auth, room.value.id);
  expect(again.ok && again.value.length).toBe(2);
});
