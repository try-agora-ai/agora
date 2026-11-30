import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { makeTestDeps } from "../../testing/deps.ts";
import { ownerOfNewWorkspace } from "../../testing/people.ts";
import { ATLAS } from "../../testing/runs.ts";
import { createAgent } from "../agents/index.ts";
import { addRoomAgent, createRoom } from "../rooms/index.ts";
import { listCollections } from "./list-collections.ts";
import { readRoomSearchScope, searchRoomLibrary } from "./search-room-library.ts";
import { setCollectionItems } from "./set-collection-items.ts";

// #1409 (ADR-0170): what enters the Company after an agent was given it, the agent reads, in its Rooms.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };

// fails if: the Company's content is fixed when the agent got it, or the Room's search does not reach the Company
it("a source added to the Company after the agent was created is found by the agent's search in its Room", async () => {
  const deps = makeTestDeps();
  const { auth: owner } = await ownerOfNewWorkspace(deps, ada);
  const company = (await listCollections(deps, owner)).collections.find((one) => one.isCompany);
  if (!company) throw new Error("The workspace has no Company");
  const agent = await createAgent(deps, owner, ATLAS, { readsCompanyByDefault: true });
  if (!agent.ok) throw new Error(agent.error.code);
  const room = await createRoom(deps, owner, { name: "Launch" });
  if (!room.ok) throw new Error(room.error.code);
  const added = await addRoomAgent(deps, owner, {
    roomId: room.value.id,
    eventId: randomUUID(),
    agentId: agent.value.id,
  });
  expect(added.ok).toBe(true);

  const dataSourceId = deps.libraryIndex.addDataSource(owner.workspaceId, { name: "Acme Notion", kind: "notion" });
  deps.libraryIndex.addDocument(dataSourceId, {
    documentId: "page-holidays",
    title: "Holidays",
    text: "The office closes on Friday.",
  });
  expect((await setCollectionItems(deps, owner, company.id, [{ dataSourceId }])).ok).toBe(true);

  const scope = await readRoomSearchScope(deps, owner, {
    roomId: room.value.id,
    agentId: agent.value.id,
    agentToolIds: [],
  });
  if (scope === undefined) throw new Error("the Room has no scope");
  const searched = await searchRoomLibrary(deps, owner, { query: "what happens on Friday", topK: 8, scope });
  expect(searched.kind === "found" ? searched.hits.map((hit) => hit.title) : searched.kind).toEqual(["Holidays"]);
});
