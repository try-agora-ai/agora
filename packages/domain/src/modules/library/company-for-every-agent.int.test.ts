import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { directSignInOf, makeTestDeps } from "../../testing/deps.ts";
import { ownerOfNewWorkspace } from "../../testing/people.ts";
import { ATLAS } from "../../testing/runs.ts";
import { archiveAgent, createAgent, getAgent } from "../agents/index.ts";
import { createWorkspace } from "../identity/index.ts";
import { addRoomAgent, createRoom } from "../rooms/index.ts";
import { createCollection } from "./create-collection.ts";
import { listCollections } from "./list-collections.ts";
import { listRoomCollections } from "./list-room-collections.ts";

// #1409 (ADR-0170): migration 0116 gives every workspace its Company and every active agent the Company, in a version
// Agora saves itself, and brings it into the agent's Rooms.

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };
const grace = { subject: "google-grace", email: "grace@initech.test", name: "Grace" };
const MIGRATION = readFileSync(
  new URL("../../../migrations/0116_company_for_every_agent.sql", import.meta.url),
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

async function knowledgeOf(deps: TestDeps, auth: AuthContext, agentId: string) {
  const agent = await getAgent(deps, auth, agentId);
  if (!agent.ok) throw new Error(agent.error.code);
  const { version, editedBy, editReason, collections } = agent.value;
  return { version, editedBy, editReason, collections: collections.map((one) => one.name) };
}

// fails if: an agent without the Company keeps lacking it, its Room does not get it, an older workspace stays without
// its Company, a Collection called "Company" becomes it, an archived agent changes, or a second run writes again
it("every workspace gets its Company and every active agent reads it, once, in its Rooms too", async () => {
  const deps = makeTestDeps();
  const acme = await ownerOfNewWorkspace(deps, ada);
  const sales = await createCollection(deps, acme.auth, { name: "Sales", items: [] });
  if (!sales.ok) throw new Error(sales.error.code);
  const atlas = await agentIn(deps, acme.auth, { ...ATLAS, collectionIds: [sales.value.id] });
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
  const clerk = await agentIn(deps, initech, { ...ATLAS, name: "Clerk" });

  const notices = await migrate(deps);
  expect(notices).toContain("workspaces without a Company: 1");
  expect(notices).toContain(`agents given the Company: workspace=workspace_${acme.auth.workspaceId} agents=1`);
  expect(notices).toContain(`agents given the Company: workspace=workspace_${globex.workspaceId} agents=1`);

  expect(await knowledgeOf(deps, acme.auth, atlas)).toEqual({
    version: 2,
    editedBy: null,
    editReason: "company_collection",
    collections: ["Company", "Sales"],
  });
  const inRoom = await listRoomCollections(deps, acme.auth, room.value.id);
  expect(inRoom.ok && inRoom.value.map((one) => one.name).sort()).toEqual(["Company", "Sales"]);
  expect(await knowledgeOf(deps, acme.auth, archived)).toMatchObject({ version: 1, collections: [] });

  const globexCollections = (await listCollections(deps, globex)).collections;
  expect(globexCollections.map(({ name, audience, isCompany }) => ({ name, audience, isCompany }))).toEqual([
    { name: "Company", audience: "open", isCompany: true },
  ]);
  expect(await knowledgeOf(deps, globex, scout)).toMatchObject({ version: 2, collections: ["Company"] });

  const initechCollections = (await listCollections(deps, initech)).collections;
  expect(initechCollections.map(({ id, isCompany }) => ({ id, isCompany }))).toEqual([
    { id: named.value.id, isCompany: false },
  ]);
  expect(await knowledgeOf(deps, initech, clerk)).toMatchObject({ version: 1, collections: [] });

  expect(await migrate(deps)).toEqual(["workspaces without a Company: 1"]);
  expect(await knowledgeOf(deps, acme.auth, atlas)).toMatchObject({ version: 2 });
  const again = await listRoomCollections(deps, acme.auth, room.value.id);
  expect(again.ok && again.value.length).toBe(2);
});
