import { expect, it } from "vitest";
import { makeTestDeps } from "../../testing/deps.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { ATLAS } from "../../testing/runs.ts";
import { createCollection, grantAccess, removeCollection, revokeAccess } from "../library/index.ts";
import { listAgentRooms } from "../rooms/index.ts";
import { archiveAgent } from "./archive-agent.ts";
import { createAgent } from "./create-agent.ts";
import { editAgent } from "./edit-agent.ts";
import { getAgent } from "./get-agent.ts";
import { listAgents } from "./list-agents.ts";
import { restoreAgent } from "./restore-agent.ts";

// #945: outside the Rooms, an agent that knows a restricted Collection is seen only by who reads all it knows.

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const grace = { subject: "google-grace", email: "grace@acme.test", name: "Grace" };
const linus = { subject: "google-linus", email: "linus@acme.test", name: "Linus" };
const bob = { subject: "google-bob", email: "bob@globex.test", name: "Bob" };

/** Acme: Ada, its Owner; Grace, a member who reads People; Linus, a member who does not. Globex: Bob and Scout. */
async function acmeWithPeople(deps: TestDeps) {
  const owner = await ownerOfNewWorkspace(deps, ada);
  const reader = await personIn(deps, owner.auth.workspaceId, grace, "member");
  const outsider = await personIn(deps, owner.auth.workspaceId, linus, "member");
  const people = await createCollection(deps, owner.auth, { name: "People", items: [] });
  if (!people.ok) throw new Error(people.error.code);
  await grantAccess(deps, owner.auth, { collectionId: people.value.id, userId: reader.auth.userId });
  const hr = await createAgent(deps, owner.auth, { ...ATLAS, name: "HR assistant", collectionIds: [people.value.id] });
  const atlas = await createAgent(deps, owner.auth, ATLAS);
  if (!hr.ok || !atlas.ok) throw new Error("agents not created");
  const other = await ownerOfNewWorkspace(deps, bob, "Globex");
  const scout = await createAgent(deps, other.auth, { ...ATLAS, name: "Scout" });
  if (!scout.ok) throw new Error(scout.error.code);
  return { owner, reader, outsider, other, peopleId: people.value.id, hrId: hr.value.id };
}

const names = async (deps: TestDeps, auth: Parameters<typeof listAgents>[1]) =>
  (await listAgents(deps, auth)).agents.map((agent) => agent.name);
const found = async (deps: TestDeps, auth: Parameters<typeof getAgent>[1], agentId: string) => {
  const result = await getAgent(deps, auth, agentId);
  return result.ok ? result.value.name : result.error.code;
};

// fails if: a member who does not read People lists or opens the agent that knows it, the Owner or a reader of People
// does not, an agent without a restricted Collection is hidden, or a workspace sees the other's agents
it("an agent that knows People is listed and opened by the Owner and who reads People only, in its workspace only", async () => {
  const deps = makeTestDeps();
  const { owner, reader, outsider, other, hrId } = await acmeWithPeople(deps);

  expect(await names(deps, owner.auth)).toEqual(["Atlas", "HR assistant"]);
  expect(await names(deps, reader.auth)).toEqual(["Atlas", "HR assistant"]);
  expect(await names(deps, outsider.auth)).toEqual(["Atlas"]);
  expect(await names(deps, other.auth)).toEqual(["Scout"]);
  expect(await found(deps, owner.auth, hrId)).toBe("HR assistant");
  expect(await found(deps, reader.auth, hrId)).toBe("HR assistant");
  expect(await found(deps, outsider.auth, hrId)).toBe("agent_not_found");
  expect(await found(deps, other.auth, hrId)).toBe("agent_not_found");
});

// fails if: a person who loses access to People still finds the agent that knows it on the next read
it("losing access to People hides the agent on the next read", async () => {
  const deps = makeTestDeps();
  const { owner, reader, peopleId, hrId } = await acmeWithPeople(deps);

  const revoked = await revokeAccess(deps, owner.auth, { collectionId: peopleId, userId: reader.auth.userId });

  expect(revoked.ok).toBe(true);
  expect(await names(deps, reader.auth)).toEqual(["Atlas"]);
  expect(await found(deps, reader.auth, hrId)).toBe("agent_not_found");
});

// fails if: a person who does not see the agent learns it exists from its Rooms or from changing it, or one who sees
// it and does not manage it is told it does not exist (#945, N1 of its review)
it("the agent's Rooms and its changes answer not found to who does not see it, and forbidden to who sees it only", async () => {
  const deps = makeTestDeps();
  const { reader, outsider, other, hrId } = await acmeWithPeople(deps);
  const code = (result: { ok: boolean; error?: { code: string } }) => (result.ok ? "ok" : result.error?.code);

  expect(code(await listAgentRooms(deps, outsider.auth, hrId))).toBe("agent_not_found");
  expect(code(await listAgentRooms(deps, other.auth, hrId))).toBe("agent_not_found");
  expect(code(await listAgentRooms(deps, reader.auth, hrId))).toBe("ok");
  expect(code(await editAgent(deps, outsider.auth, hrId, ATLAS))).toBe("agent_not_found");
  expect(code(await archiveAgent(deps, outsider.auth, hrId))).toBe("agent_not_found");
  expect(code(await restoreAgent(deps, outsider.auth, hrId, {}))).toBe("agent_not_found");
  expect(code(await archiveAgent(deps, reader.auth, hrId))).toBe("forbidden");
  expect(code(await restoreAgent(deps, reader.auth, hrId, {}))).toBe("forbidden");
  expect(code(await editAgent(deps, reader.auth, hrId, ATLAS))).toBe("forbidden");
});

// fails if: an agent whose only Collection is open to the workspace (ADR-0101) is hidden from a member without a grant
it("an agent that knows an open Collection is seen by every member", async () => {
  const deps = makeTestDeps();
  const { owner, outsider } = await acmeWithPeople(deps);
  const handbook = await createCollection(deps, owner.auth, { name: "Handbook", items: [], audience: "open" });
  if (!handbook.ok) throw new Error(handbook.error.code);
  const guide = await createAgent(deps, owner.auth, { ...ATLAS, name: "Guide", collectionIds: [handbook.value.id] });
  if (!guide.ok) throw new Error(guide.error.code);

  expect(await names(deps, outsider.auth)).toEqual(["Atlas", "Guide"]);
  expect(await found(deps, outsider.auth, guide.value.id)).toBe("Guide");
  expect((await listAgentRooms(deps, outsider.auth, guide.value.id)).ok).toBe(true);
});

// fails if: a restricted Collection removed while the agent was archived still hides it from who does not read it
it("a Collection removed while the agent was archived no longer hides it", async () => {
  const deps = makeTestDeps();
  const { owner, outsider, peopleId, hrId } = await acmeWithPeople(deps);
  expect((await archiveAgent(deps, owner.auth, hrId)).ok).toBe(true);
  expect((await removeCollection(deps, owner.auth, peopleId)).ok).toBe(true);

  const restored = await restoreAgent(deps, outsider.auth, hrId, {});

  expect(restored.ok ? "ok" : restored.error.code).toBe("forbidden");
  expect((await listAgentRooms(deps, outsider.auth, hrId)).ok).toBe(true);
});
