import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { makeTestDeps } from "../../testing/deps.ts";
import { FakeToolServer } from "../../testing/fakes/tool-server.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { ATLAS } from "../../testing/runs.ts";
import { createAgent } from "../agents/index.ts";
import { changeWorkspaceRole, createSkill, createTool, listSkills, retireTool } from "../library/index.ts";
import { createConversation, deleteConversation, listRoomEvents } from "../rooms/index.ts";
import { acceptCreationProposal, declineCreationProposal, proposeCreation } from "./creation-proposals.ts";
import { proposeSkillTools } from "./propose-skill-tool.ts";

// #848: Metis proposes in the owner's private conversation, and only their click creates, once.

type TestDeps = ReturnType<typeof makeTestDeps>;
type Auth = Awaited<ReturnType<typeof ownerOfNewWorkspace>>["auth"];

const ada = { subject: "ada", email: "ada@acme.test", name: "Ada" };
const tess = { subject: "tess", email: "tess@globex.test", name: "Tess" };
const mia = { subject: "mia", email: "mia@acme.test", name: "Mia" };
const uma = { subject: "uma", email: "uma@acme.test", name: "Uma" };

const NO_TOOLS: string[] = [];
const REFUNDS = {
  kind: "skill" as const,
  name: "Refunds",
  description: "Handles refunds.",
  whenToUse: "When a customer asks for a refund.",
  instructions: "zqproposal Check the order first.",
  toolIds: NO_TOOLS,
};

const SERVER = "https://mcp.linear.test/mcp";
const TOKEN = "lin_api_dedicated-account";

function withServer() {
  const toolServer = new FakeToolServer();
  toolServer.serve(SERVER, TOKEN, [
    { name: "list_issues", description: null, inputSchema: { type: "object" }, readOnlyHint: true },
  ]);
  return makeTestDeps({ toolServer });
}

async function toolIn(deps: TestDeps, auth: Auth, name: string): Promise<string> {
  const created = await createTool(deps, auth, {
    name,
    serverUrl: SERVER,
    token: TOKEN,
    accountName: "bot@acme.test",
    audienceCollectionId: null,
  });
  if (!created.ok) throw new Error(created.error.code);
  return created.value.id;
}

async function conversationOf(deps: TestDeps, auth: Auth): Promise<string> {
  const created = await createConversation(deps, auth, {});
  if (!created.ok) throw new Error(created.error.code);
  return created.value.id;
}

async function metisOf(deps: TestDeps, auth: Auth): Promise<string> {
  const created = await createAgent(deps, auth, {
    ...ATLAS,
    name: `Metis ${randomUUID().slice(0, 8)}`,
    toolIds: [],
    skillIds: [],
    collectionIds: [],
  });
  if (!created.ok) throw new Error(created.error.code);
  return created.value.id;
}

async function proposed(deps: TestDeps, auth: Auth, draft: typeof REFUNDS = REFUNDS) {
  const conversationId = await conversationOf(deps, auth);
  const made = await proposeCreation(deps, auth, {
    conversationId,
    eventId: randomUUID(),
    agentId: await metisOf(deps, auth),
    draft,
  });
  if (!made.ok) throw new Error(made.error.code);
  return { conversationId, proposalId: made.value.proposalId };
}

const typesIn = async (deps: TestDeps, auth: Auth, roomId: string) => {
  const read = await listRoomEvents(deps, auth, { roomId, after: 0, limit: 100 });
  if (!read.ok) throw new Error(read.error.code);
  return read.value.events.map((event) => event.type);
};

const skillNames = async (deps: TestDeps, auth: Auth) => {
  const listed = await listSkills(deps, auth);
  if (!listed.ok) throw new Error(listed.error.code);
  return listed.value.filter((skill) => skill.origin === "workspace").map((skill) => skill.name);
};

// fails if: proposing writes a Skill, or the proposal is not in the conversation's log
it("a proposal stays in the conversation and creates nothing in the Library", async () => {
  const deps = makeTestDeps();
  const { auth } = await ownerOfNewWorkspace(deps, ada);

  const { conversationId } = await proposed(deps, auth);

  expect(await typesIn(deps, auth, conversationId)).toEqual(["creation.proposed"]);
  expect(await skillNames(deps, auth)).toEqual([]);
});

// fails if: an id outside the person's list reaches the proposal
it("a Tool outside the person's list is dropped from the proposal", async () => {
  const deps = withServer();
  const { auth } = await ownerOfNewWorkspace(deps, ada);
  const linear = await toolIn(deps, auth, "Linear");
  await toolIn(deps, auth, "Not asked for");
  const other = await ownerOfNewWorkspace(deps, tess);
  const elsewhere = await toolIn(deps, other.auth, "Globex Linear");

  const conversationId = await conversationOf(deps, auth);
  const made = await proposeCreation(deps, auth, {
    conversationId,
    eventId: randomUUID(),
    agentId: await metisOf(deps, auth),
    draft: { ...REFUNDS, toolIds: [linear, elsewhere, "not-an-id"] },
  });

  expect(made).toMatchObject({ ok: true, value: { dropped: 2 } });
  const read = await listRoomEvents(deps, auth, { roomId: conversationId, after: 0, limit: 10 });
  if (!read.ok) throw new Error(read.error.code);
  const [event] = read.value.events;
  if (event?.type !== "creation.proposed") throw new Error("no proposal");
  expect(event.payload.proposal.tools).toEqual([{ id: linear, name: "Linear" }]);
});

// fails if: a person who may not manage Skills gets a proposal, or a proposal lands in a Room
it("only who may create gets a proposal, and only in their own conversation", async () => {
  const deps = makeTestDeps();
  const { auth } = await ownerOfNewWorkspace(deps, ada);
  const member = await personIn(deps, auth.workspaceId, mia, "member");
  const agentId = await metisOf(deps, auth);

  const hers = await conversationOf(deps, member.auth);
  expect(
    await proposeCreation(deps, member.auth, {
      conversationId: hers,
      eventId: randomUUID(),
      agentId,
      draft: REFUNDS,
    }),
  ).toEqual({ ok: false, error: { code: "forbidden" } });
  expect(
    await proposeCreation(deps, auth, { conversationId: hers, eventId: randomUUID(), agentId, draft: REFUNDS }),
  ).toEqual({ ok: false, error: { code: "conversation_not_found" } });
  expect(await typesIn(deps, member.auth, hers)).toEqual([]);
});

// fails if: a field past the Skill's limits becomes a proposal the person could not save
it("a proposal with a field a Skill cannot hold is refused", async () => {
  const deps = makeTestDeps();
  const { auth } = await ownerOfNewWorkspace(deps, ada);
  const conversationId = await conversationOf(deps, auth);

  const made = await proposeCreation(deps, auth, {
    conversationId,
    eventId: randomUUID(),
    agentId: await metisOf(deps, auth),
    draft: { ...REFUNDS, name: "" },
  });

  expect(made).toEqual({ ok: false, error: { code: "invalid_proposal", fields: ["name"] } });
});

// fails if: Create does not write the Skill and the decision together
it("accepting creates the Skill as proposed and records it in the conversation", async () => {
  const deps = makeTestDeps();
  const { auth } = await ownerOfNewWorkspace(deps, ada);
  const { conversationId, proposalId } = await proposed(deps, auth);

  const accepted = await acceptCreationProposal(deps, auth, { conversationId, proposalId });

  expect(accepted).toMatchObject({
    ok: true,
    value: { kind: "skill", skill: { name: "Refunds", whenToUse: "When a customer asks for a refund." } },
  });
  expect(await skillNames(deps, auth)).toEqual(["Refunds"]);
  expect(await typesIn(deps, auth, conversationId)).toEqual(["creation.proposed", "creation.completed"]);
});

// fails if: the editor's save writes what was proposed instead of what the person saved
it("accepting with what the editor saved creates that, not what was proposed", async () => {
  const deps = makeTestDeps();
  const { auth } = await ownerOfNewWorkspace(deps, ada);
  const { conversationId, proposalId } = await proposed(deps, auth);
  const { kind: _kind, ...fields } = REFUNDS;

  await acceptCreationProposal(deps, auth, {
    conversationId,
    proposalId,
    edited: { ...fields, name: "Refunds, edited" },
  });

  expect(await skillNames(deps, auth)).toEqual(["Refunds, edited"]);
});

// fails if: the second click makes a second Skill or answers an error instead of the Skill made
it("accepting again answers the same Skill and creates no other", async () => {
  const deps = makeTestDeps();
  const { auth } = await ownerOfNewWorkspace(deps, ada);
  const { conversationId, proposalId } = await proposed(deps, auth);

  const first = await acceptCreationProposal(deps, auth, { conversationId, proposalId });
  const second = await acceptCreationProposal(deps, auth, { conversationId, proposalId });

  if (!first.ok || !second.ok) throw new Error("not accepted");
  expect(second.value.skill.id).toBe(first.value.skill.id);
  expect(await typesIn(deps, auth, conversationId)).toEqual(["creation.proposed", "creation.completed"]);
});

// fails if: two simultaneous accepts each create; the invariant holds under any interleaving
it("ten simultaneous accepts of one proposal create one Skill", async () => {
  const deps = makeTestDeps();
  const { auth } = await ownerOfNewWorkspace(deps, ada);
  const { conversationId, proposalId } = await proposed(deps, auth);

  const results = await Promise.all(
    Array.from({ length: 10 }, () => acceptCreationProposal(deps, auth, { conversationId, proposalId })),
  );

  expect(results.filter((result) => !result.ok)).toEqual([]);
  expect(await skillNames(deps, auth)).toEqual(["Refunds"]);
  expect(await typesIn(deps, auth, conversationId)).toEqual(["creation.proposed", "creation.completed"]);
});

// fails if: a decided proposal takes the other decision
it("a declined proposal creates nothing and cannot be accepted, and a created one cannot be declined", async () => {
  const deps = makeTestDeps();
  const { auth } = await ownerOfNewWorkspace(deps, ada);
  const declined = await proposed(deps, auth);
  const created = await proposed(deps, auth);

  expect(await declineCreationProposal(deps, auth, declined)).toEqual({ ok: true, value: undefined });
  expect(await declineCreationProposal(deps, auth, declined)).toEqual({ ok: true, value: undefined });
  expect(await acceptCreationProposal(deps, auth, declined)).toEqual({
    ok: false,
    error: { code: "proposal_decided" },
  });
  expect(await skillNames(deps, auth)).toEqual([]);

  await acceptCreationProposal(deps, auth, created);
  expect(await declineCreationProposal(deps, auth, created)).toEqual({
    ok: false,
    error: { code: "proposal_decided" },
  });
});

// fails if: the permission is the one of the proposal's moment, not the click's
it("who lost the role since the proposal is refused by the policy, and can decline", async () => {
  const deps = makeTestDeps();
  const { auth } = await ownerOfNewWorkspace(deps, ada);
  const other = await personIn(deps, auth.workspaceId, uma, "owner");
  const { conversationId, proposalId } = await proposed(deps, other.auth);
  await changeWorkspaceRole(deps, auth, { userId: other.auth.userId, role: "member" });

  expect(await acceptCreationProposal(deps, other.auth, { conversationId, proposalId })).toEqual({
    ok: false,
    error: { code: "forbidden" },
  });
  expect(await skillNames(deps, auth)).toEqual([]);
  expect(await typesIn(deps, other.auth, conversationId)).toEqual(["creation.proposed"]);
  expect(await declineCreationProposal(deps, other.auth, { conversationId, proposalId })).toMatchObject({ ok: true });
});

// fails if: a person who left the role still gets the stored answer of a resend (#162)
it("a resend after losing the role is refused too", async () => {
  const deps = makeTestDeps();
  const { auth } = await ownerOfNewWorkspace(deps, ada);
  const other = await personIn(deps, auth.workspaceId, uma, "owner");
  const { conversationId, proposalId } = await proposed(deps, other.auth);
  await acceptCreationProposal(deps, other.auth, { conversationId, proposalId });
  await changeWorkspaceRole(deps, auth, { userId: other.auth.userId, role: "member" });

  expect(await acceptCreationProposal(deps, other.auth, { conversationId, proposalId })).toEqual({
    ok: false,
    error: { code: "forbidden" },
  });
});

// fails if: the options are the proposal's moment, not the click's
it("a Tool retired since the proposal refuses the creation, and the proposal stays open", async () => {
  const deps = withServer();
  const { auth } = await ownerOfNewWorkspace(deps, ada);
  const linear = await toolIn(deps, auth, "Linear");
  const { conversationId, proposalId } = await proposed(deps, auth, { ...REFUNDS, toolIds: [linear] });
  await retireTool(deps, auth, { toolId: linear });

  expect(await acceptCreationProposal(deps, auth, { conversationId, proposalId })).toEqual({
    ok: false,
    error: { code: "tool_not_found" },
  });
  expect(await typesIn(deps, auth, conversationId)).toEqual(["creation.proposed"]);
});

// fails if: a name taken since the proposal is a 500 or spends the proposal
it("a name taken since the proposal refuses the creation, and the proposal stays open", async () => {
  const deps = makeTestDeps();
  const { auth } = await ownerOfNewWorkspace(deps, ada);
  const { conversationId, proposalId } = await proposed(deps, auth);
  const { kind: _kind, ...fields } = REFUNDS;
  await createSkill(deps, auth, fields);

  expect(await acceptCreationProposal(deps, auth, { conversationId, proposalId })).toEqual({
    ok: false,
    error: { code: "skill_name_taken" },
  });
  expect(await typesIn(deps, auth, conversationId)).toEqual(["creation.proposed"]);
});

// fails if: anyone but the conversation's owner reaches the proposal: an Owner, another workspace
it("another person, an Owner included, and another workspace read it as not existing", async () => {
  const deps = makeTestDeps();
  const { auth } = await ownerOfNewWorkspace(deps, ada);
  const member = await personIn(deps, auth.workspaceId, mia, "member");
  const other = await ownerOfNewWorkspace(deps, tess);
  const hers = await personIn(deps, auth.workspaceId, uma, "owner");
  const { conversationId, proposalId } = await proposed(deps, hers.auth);

  for (const stranger of [auth, member.auth, other.auth]) {
    const refused = { ok: false, error: { code: "proposal_not_found" } };
    expect(await acceptCreationProposal(deps, stranger, { conversationId, proposalId })).toEqual(refused);
    expect(await declineCreationProposal(deps, stranger, { conversationId, proposalId })).toEqual(refused);
  }
  expect(await skillNames(deps, auth)).toEqual([]);
  expect(await skillNames(deps, other.auth)).toEqual([]);
  expect(await typesIn(deps, hers.auth, conversationId)).toEqual(["creation.proposed"]);
});

// fails if: an event of another type, or a proposal of a conversation deleted, is taken for a proposal
it("what is not an open proposal reads as not existing", async () => {
  const deps = makeTestDeps();
  const { auth } = await ownerOfNewWorkspace(deps, ada);
  const { conversationId, proposalId } = await proposed(deps, auth);

  expect(await acceptCreationProposal(deps, auth, { conversationId, proposalId: randomUUID() })).toEqual({
    ok: false,
    error: { code: "proposal_not_found" },
  });

  await deleteConversation(deps, auth, { conversationId });
  expect(await acceptCreationProposal(deps, auth, { conversationId, proposalId })).toEqual({
    ok: false,
    error: { code: "proposal_not_found" },
  });
});

// fails if: a proposal's text reaches a log (ADR-0014)
it("no log carries the text of the proposal", async () => {
  const deps = makeTestDeps();
  const { auth } = await ownerOfNewWorkspace(deps, ada);
  const { conversationId, proposalId } = await proposed(deps, auth);
  await acceptCreationProposal(deps, auth, { conversationId, proposalId });

  const logged = JSON.stringify(deps.logger.lines);
  expect(logged).toContain("creation proposal accepted");
  expect(logged).not.toContain("zqproposal");
});

const toolInput = (conversationId: string, agentId: string, step: () => boolean = () => true) => ({
  runId: randomUUID(),
  roomId: conversationId,
  agentId,
  step,
});
const signal = new AbortController().signal;
const ARGS = {
  name: "Refunds",
  description: "",
  whenToUse: "When a customer asks for a refund.",
  instructions: "Check the order first.",
  toolIds: NO_TOOLS,
};

async function proposeTool(deps: TestDeps, auth: Auth, input: ReturnType<typeof toolInput>) {
  const [tool] = await proposeSkillTools(deps, auth, input);
  if (!tool || !("inputSchema" in tool)) throw new Error("No proposal tool");
  return tool;
}

// fails if: the tool creates, a retried step proposes twice, or the model is told something was created
it("the tool of Metis writes one proposal per configuration of a run and creates nothing", async () => {
  const deps = makeTestDeps();
  const { auth } = await ownerOfNewWorkspace(deps, ada);
  const conversationId = await conversationOf(deps, auth);
  const tool = await proposeTool(deps, auth, toolInput(conversationId, await metisOf(deps, auth)));

  const first = await tool.execute(ARGS, signal);
  await tool.execute(ARGS, signal);
  await tool.execute({ ...ARGS, name: "Refunds, shorter" }, signal);

  expect(first.content).toContain("Nothing was created");
  expect(await typesIn(deps, auth, conversationId)).toEqual(["creation.proposed", "creation.proposed"]);
  expect(await skillNames(deps, auth)).toEqual([]);
});

// fails if: the model reads Tools outside the person's list, or its ids do not come back to their bare form
it("the tool lists the person's Tools by public id, and takes them back", async () => {
  const deps = withServer();
  const { auth } = await ownerOfNewWorkspace(deps, ada);
  const linear = await toolIn(deps, auth, "Linear");
  const other = await ownerOfNewWorkspace(deps, tess);
  await toolIn(deps, other.auth, "Globex Linear");
  const conversationId = await conversationOf(deps, auth);
  const tool = await proposeTool(deps, auth, toolInput(conversationId, await metisOf(deps, auth)));

  expect(tool.description).toContain(`tool_${linear}`);
  expect(tool.description).not.toContain("Globex Linear");
  await tool.execute({ ...ARGS, toolIds: [`tool_${linear}`, "tool_00000000-0000-7000-8000-000000000000"] }, signal);

  const read = await listRoomEvents(deps, auth, { roomId: conversationId, after: 0, limit: 10 });
  if (!read.ok) throw new Error(read.error.code);
  const [event] = read.value.events;
  if (event?.type !== "creation.proposed") throw new Error("no proposal");
  expect(event.payload.proposal.tools).toEqual([{ id: linear, name: "Linear" }]);
});

// fails if: who may not create a Skill is offered the tool, or a model's bad field is written
it("who may not create is not offered the tool, and a bad field is told back to the model", async () => {
  const deps = makeTestDeps();
  const { auth } = await ownerOfNewWorkspace(deps, ada);
  const member = await personIn(deps, auth.workspaceId, mia, "member");
  const agentId = await metisOf(deps, auth);
  const hers = await conversationOf(deps, member.auth);
  expect(await proposeSkillTools(deps, member.auth, toolInput(hers, agentId))).toEqual([]);

  const conversationId = await conversationOf(deps, auth);
  const tool = await proposeTool(deps, auth, toolInput(conversationId, agentId));
  const refused = await tool.execute({ ...ARGS, instructions: "" }, signal);

  expect(refused).toMatchObject({ resultCount: 0 });
  expect(refused.content).toContain("instructions");
  expect(await typesIn(deps, auth, conversationId)).toEqual([]);
});

// fails if: the proposal does not count as a step of the run
it("the tool respects the run's step limit", async () => {
  const deps = makeTestDeps();
  const { auth } = await ownerOfNewWorkspace(deps, ada);
  const conversationId = await conversationOf(deps, auth);
  const tool = await proposeTool(
    deps,
    auth,
    toolInput(conversationId, await metisOf(deps, auth), () => false),
  );

  expect(await tool.execute(ARGS, signal)).toEqual({ content: "The run reached its step limit.", resultCount: 0 });
  expect(await typesIn(deps, auth, conversationId)).toEqual([]);
});

it("two proposals in the same conversation have independent decisions and keep their Tools", async () => {
  const deps = withServer();
  const { auth } = await ownerOfNewWorkspace(deps, ada);
  const toolId = await toolIn(deps, auth, "Linear");
  const conversationId = await conversationOf(deps, auth);
  const agentId = await metisOf(deps, auth);
  const proposalIds = [randomUUID(), randomUUID()];
  for (const [index, eventId] of proposalIds.entries()) {
    expect(
      (
        await proposeCreation(deps, auth, {
          conversationId,
          eventId,
          agentId,
          draft: { ...REFUNDS, name: `Refunds ${index}`, toolIds: [toolId] },
        })
      ).ok,
    ).toBe(true);
    const accepted = await acceptCreationProposal(deps, auth, { conversationId, proposalId: eventId });
    expect(accepted).toMatchObject({
      ok: true,
      value: { kind: "skill", skill: { name: `Refunds ${index}`, tools: [{ id: toolId, name: "Linear" }] } },
    });
  }
  const read = await listRoomEvents(deps, auth, { roomId: conversationId, after: 0, limit: 10 });
  if (!read.ok) throw new Error(read.error.code);
  expect(read.value.events.map((event) => event.type)).toEqual([
    "creation.proposed",
    "creation.completed",
    "creation.proposed",
    "creation.completed",
  ]);
});

it("proposal audit facts identify decisions, edits and resends without configuration", async () => {
  const deps = makeTestDeps();
  const { auth } = await ownerOfNewWorkspace(deps, ada);
  const ref = await proposed(deps, auth);
  const made = await acceptCreationProposal(deps, auth, ref);
  if (!made.ok) throw new Error(made.error.code);
  const facts = {
    roomId: `room_${ref.conversationId}`,
    proposalId: `proposal_${ref.proposalId}`,
    workspaceId: `workspace_${auth.workspaceId}`,
    userId: `user_${auth.userId}`,
  };
  expect(deps.logger.lines).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ msg: "creation proposal made", ...facts, dropped: 0 }),
      expect.objectContaining({
        msg: "creation proposal accepted",
        ...facts,
        skillId: `skill_${made.value.skill.id}`,
        edited: false,
      }),
      expect.objectContaining({
        msg: "skill created",
        skillId: `skill_${made.value.skill.id}`,
        workspaceId: `workspace_${auth.workspaceId}`,
        actorId: `user_${auth.userId}`,
        version: 1,
      }),
    ]),
  );
  expect(await acceptCreationProposal(deps, auth, ref)).toMatchObject({ ok: true, value: { kind: "skill" } });
  const other = await proposed(deps, auth);
  await acceptCreationProposal(deps, auth, {
    ...other,
    edited: { ...REFUNDS, name: "Edited", toolIds: [] },
  });
  expect(deps.logger.lines).toContainEqual(
    expect.objectContaining({
      msg: "creation proposal accepted",
      proposalId: `proposal_${other.proposalId}`,
      edited: true,
    }),
  );
  const declined = await proposed(deps, auth);
  await declineCreationProposal(deps, auth, declined);
  await declineCreationProposal(deps, auth, declined);
  expect(deps.logger.lines.filter((line) => line.msg === "creation proposal declined")).toEqual([
    expect.objectContaining({
      msg: "creation proposal declined",
      roomId: `room_${declined.conversationId}`,
      proposalId: `proposal_${declined.proposalId}`,
    }),
  ]);
});

it("proposal id conflicts and deleted conversations do not become proposals", async () => {
  const deps = makeTestDeps();
  const { auth } = await ownerOfNewWorkspace(deps, ada);
  const ref = await proposed(deps, auth);
  const agentId = await metisOf(deps, auth);
  expect(
    await proposeCreation(deps, auth, {
      conversationId: ref.conversationId,
      eventId: ref.proposalId,
      agentId,
      draft: { ...REFUNDS, name: "Changed" },
    }),
  ).toEqual({ ok: false, error: { code: "conversation_not_found" } });
  await deleteConversation(deps, auth, { conversationId: ref.conversationId });
  expect(
    await proposeCreation(deps, auth, {
      conversationId: ref.conversationId,
      eventId: randomUUID(),
      agentId,
      draft: REFUNDS,
    }),
  ).toEqual({ ok: false, error: { code: "conversation_not_found" } });
});

it("the model receives required fields and the limits it must respect", async () => {
  const deps = makeTestDeps();
  const { auth } = await ownerOfNewWorkspace(deps, ada);
  const conversationId = await conversationOf(deps, auth);
  const input = toolInput(conversationId, await metisOf(deps, auth));
  const tool = await proposeTool(deps, auth, input);
  expect(tool.name).toBe("propose_skill");
  expect(tool.inputSchema).toEqual({
    type: "object",
    properties: {
      name: { type: "string", description: "At most 60 characters, with no line break." },
      description: { type: "string", description: "What it helps with, at most 180 characters. May be empty." },
      whenToUse: { type: "string", description: "When an agent follows it, at most 2,000 characters." },
      instructions: { type: "string", description: "The steps, the output and the limits, at most 20,000 characters." },
      toolIds: {
        type: "array",
        items: { type: "string" },
        description: "The ids of the Tools it needs, from the list. May be empty.",
      },
    },
    required: ["name", "description", "whenToUse", "instructions", "toolIds"],
  });
  expect(await tool.execute(ARGS, signal)).toEqual({
    content: "The person now sees the proposal and decides on it. Nothing was created.",
    resultCount: 1,
  });
  expect(await tool.execute({ ...ARGS, toolIds: [null, 3, "outside"] }, signal)).toEqual({
    content:
      "The person now sees the proposal and decides on it. Nothing was created. 2 Tool ids were not in your list and were left out.",
    resultCount: 1,
  });
  expect(await tool.execute({ ...ARGS, toolIds: "not-a-list" }, signal)).toEqual({
    content: "The person now sees the proposal and decides on it. Nothing was created.",
    resultCount: 1,
  });
  expect(await tool.execute({ ...ARGS, name: "", instructions: "" }, signal)).toEqual({
    content: "Nothing was proposed. Fix these fields and call again: name, instructions.",
    resultCount: 0,
  });
  await deleteConversation(deps, auth, { conversationId });
  expect(await tool.execute(ARGS, signal)).toEqual({
    content: "Nothing was proposed: this person may not create Skills here.",
    resultCount: 0,
  });
});

it("a name conflict wins before an invalid Tool and direct creation writes its audit facts", async () => {
  const deps = makeTestDeps();
  const { auth } = await ownerOfNewWorkspace(deps, ada);
  const made = await createSkill(deps, auth, { ...REFUNDS, toolIds: [] });
  if (!made.ok) throw new Error(made.error.code);
  expect(deps.logger.lines).toContainEqual(
    expect.objectContaining({ msg: "skill created", skillId: `skill_${made.value.id}`, version: 1 }),
  );
  expect(await createSkill(deps, auth, { ...REFUNDS, toolIds: [randomUUID()] })).toEqual({
    ok: false,
    error: { code: "skill_name_taken" },
  });
});
