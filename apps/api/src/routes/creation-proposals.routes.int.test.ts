import { randomUUID } from "node:crypto";
import { AcceptedProposal, Problem, RoomEventsResponse, toPublicId } from "@agora/contracts";
import {
  type AuthContext,
  changeWorkspaceRole,
  createAgent,
  createConversation,
  createSkill,
  listSkills,
  proposeCreation,
} from "@agora/domain";
import { makeTestDeps, ownerOfNewWorkspace, personIn } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";

// #848: the card's three answers, through the routes the web calls: only the owner of the conversation reaches a
// proposal, and it creates once.

type App = ReturnType<typeof createApp>;
type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };

const REFUNDS = {
  name: "Refunds",
  description: "",
  whenToUse: "When a customer asks for a refund.",
  instructions: "Check the order first.",
};

const send = (app: App, session: Headers, path: string, body: unknown = {}) =>
  app.request(path, {
    method: "POST",
    headers: { ...Object.fromEntries(session), "content-type": "application/json" },
    body: JSON.stringify(body),
  });

async function proposal(deps: TestDeps, auth: AuthContext) {
  const conversation = await createConversation(deps, auth, {});
  if (!conversation.ok) throw new Error(conversation.error.code);
  const metis = await createAgent(deps, auth, {
    name: `Metis ${randomUUID().slice(0, 8)}`,
    description: "",
    instructions: "Help.",
    model: "test-small",
    toolIds: [],
    skillIds: [],
    collectionIds: [],
  });
  if (!metis.ok) throw new Error(metis.error.code);
  const made = await proposeCreation(deps, auth, {
    conversationId: conversation.value.id,
    eventId: randomUUID(),
    agentId: metis.value.id,
    draft: { kind: "skill", ...REFUNDS, toolIds: [] },
  });
  if (!made.ok) throw new Error(made.error.code);
  const room = toPublicId("room", conversation.value.id);
  const id = toPublicId("proposal", made.value.proposalId);
  return { room, base: `/conversations/${room}/proposals/${id}` };
}

// fails if: the events of a proposal do not fit the contract, or Create does not answer the Skill
it("the owner reads the proposal in the log and Create answers the Skill, again on a resend", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { headers: session, auth } = await ownerOfNewWorkspace(deps, ada);
  const { room, base } = await proposal(deps, auth);

  const read = await expectJson(
    await app.request(`/rooms/${room}/events`, { headers: session }),
    200,
    RoomEventsResponse,
  );
  expect(read.events[0]).toMatchObject({
    type: "creation.proposed",
    payload: { proposal: { kind: "skill", name: "Refunds", tools: [] } },
  });

  const first = await expectJson(await send(app, session, `${base}/accept`), 200, AcceptedProposal);
  const second = await expectJson(await send(app, session, `${base}/accept`), 200, AcceptedProposal);

  expect(first.skill.name).toBe("Refunds");
  expect(second.skill.id).toBe(first.skill.id);
  const after = await expectJson(
    await app.request(`/rooms/${room}/events`, { headers: session }),
    200,
    RoomEventsResponse,
  );
  expect(after.events.map((event) => event.type)).toEqual(["creation.proposed", "creation.completed"]);
  expect(after.events[1]).toMatchObject({
    author: { type: "system" },
    payload: { item: { kind: "skill", id: first.skill.id, name: "Refunds" } },
  });
});

// fails if: the editor's save is not checked as any other save, or is not what gets created
it("the editor's save creates what was saved, and a field out of the rules gets 400", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { headers: session, auth } = await ownerOfNewWorkspace(deps, ada);
  const { base } = await proposal(deps, auth);

  const invalid = await send(app, session, `${base}/accept`, { skill: { ...REFUNDS, name: "", toolIds: [] } });
  expect(invalid.status).toBe(400);

  const saved = await expectJson(
    await send(app, session, `${base}/accept`, { skill: { ...REFUNDS, name: "Edited", toolIds: [] } }),
    200,
    AcceptedProposal,
  );
  expect(saved.skill.name).toBe("Edited");
});

// fails if: a decided proposal takes the other decision, or that is not told by its code
it("after Decline, Create answers proposal_decided", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { headers: session, auth } = await ownerOfNewWorkspace(deps, ada);
  const { base } = await proposal(deps, auth);

  expect((await send(app, session, `${base}/decline`)).status).toBe(204);
  expect((await send(app, session, `${base}/decline`)).status).toBe(204);

  const refused = await expectJson(await send(app, session, `${base}/accept`), 409, Problem);
  expect(refused.code).toBe("proposal_decided");
});

// fails if: a taken name is not shown on its field, as the form reads it
it("a name taken since the proposal answers the field's problem", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { headers: session, auth } = await ownerOfNewWorkspace(deps, ada);
  const { base } = await proposal(deps, auth);
  await createSkill(deps, auth, { ...REFUNDS, toolIds: [] });

  const refused = await expectJson(await send(app, session, `${base}/accept`), 409, Problem);
  expect(refused.code).toBe("skill_name_taken");
  expect(refused.detail).toMatch(/^name: /);
});

// fails if: a person other than the conversation's owner tells it from one that does not exist
it("another person of the workspace, and another workspace, get 404", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { auth } = await ownerOfNewWorkspace(deps, ada);
  const { base } = await proposal(deps, auth);
  const member = await personIn(deps, auth.workspaceId, bea, "member");
  const outsider = await ownerOfNewWorkspace(deps, linus, "Globex");

  for (const { headers: stranger } of [member, outsider]) {
    expect((await send(app, stranger, `${base}/accept`)).status).toBe(404);
    expect((await send(app, stranger, `${base}/decline`)).status).toBe(404);
  }
});

// fails if: who lost the role since the proposal creates, or is not told why
it("who may no longer create gets the policy's refusal, and nothing is created", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { auth } = await ownerOfNewWorkspace(deps, ada);
  const second = await personIn(deps, auth.workspaceId, bea, "owner");
  const { base } = await proposal(deps, second.auth);
  await changeWorkspaceRole(deps, auth, { userId: second.auth.userId, role: "member" });

  const refused = await expectJson(await send(app, second.headers, `${base}/accept`), 404, Problem);

  expect(refused.title).toBe("Not found");
  expect(refused.detail).toBe("Your role in this workspace doesn't let you create this.");
  const listed = await listSkills(deps, auth);
  expect(listed.ok && listed.value.filter((skill) => skill.origin === "workspace")).toEqual([]);
});

// fails if: the routes answer without a session
it("without a session the routes answer 401", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const path = `/conversations/${toPublicId("room", randomUUID())}/proposals/${toPublicId("proposal", randomUUID())}`;
  expect((await send(app, new Headers({ origin: deps.webOrigin }), `${path}/accept`)).status).toBe(401);
});

it("a completed proposal cannot be declined, and a missing one stays hidden", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { headers: session, auth } = await ownerOfNewWorkspace(deps, ada);
  const { base, room } = await proposal(deps, auth);
  await expectJson(await send(app, session, `${base}/accept`), 200, AcceptedProposal);
  expect((await expectJson(await send(app, session, `${base}/decline`), 409, Problem)).code).toBe("proposal_decided");
  const missing = `/conversations/${room}/proposals/${toPublicId("proposal", randomUUID())}/decline`;
  expect((await expectJson(await send(app, session, missing), 404, Problem)).code).toBe("not_found");
  const other = await proposal(deps, auth);
  await send(app, session, `${other.base}/decline`);
  const after = await expectJson(
    await app.request(`/rooms/${other.room}/events`, { headers: session }),
    200,
    RoomEventsResponse,
  );
  expect(after.events[1]).toMatchObject({
    type: "creation.declined",
    author: { type: "system" },
    payload: { decidedBy: toPublicId("user", auth.userId) },
  });
});
