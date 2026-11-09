import { createHash, randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { makeTestDeps } from "../../testing/deps.ts";
import { FakeToolServer } from "../../testing/fakes/tool-server.ts";
import { setCreationRule } from "../../testing/governance.ts";
import { holdingRoom, startAndWait } from "../../testing/locks.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { queuedPersonalRun, workingPersonalRun } from "../../testing/personal-run.ts";
import { testWorker } from "../../testing/worker.ts";
import { changeWorkspaceRole, createSkill, createTool, listSkills, retireTool } from "../library/index.ts";
import { deleteConversation, incrementPermissionsVersion, listRoomEvents, roomChannel } from "../rooms/index.ts";
import {
  beginGeneration,
  changeRunState,
  postRunReply,
  proposeCreation,
  proposeSkillTools,
  readRunStart,
  stopRun,
} from "../runs/index.ts";
import { acceptCreationProposal, declineCreationProposal } from "./creation-proposals.ts";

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

// fails if: a proposal generated before the gate's current permission snapshot enters the conversation
it("a stale proposal is refused without a decision, a Skill, or ending its real run", async () => {
  const deps = makeTestDeps();
  const { auth } = await ownerOfNewWorkspace(deps, ada);
  const scene = await workingPersonalRun(deps, auth);
  const input = { ...scene, eventId: randomUUID(), draft: REFUNDS, permissionsVersion: scene.permissionsVersion + 1 };
  expect(await proposeCreation(deps, auth, input)).toEqual({ ok: false, error: { code: "permissions_changed" } });
  const read = await listRoomEvents(deps, auth, { roomId: scene.conversationId, after: scene.after, limit: 10 });
  expect(read.ok && read.value.events).toEqual([]);
  expect(await skillNames(deps, auth)).toEqual([]);
  expect(await readRunStart(deps, auth, scene.runId)).toMatchObject({ activeInRoom: 1 });
});

// fails if: refreshing G0 lets an older generation through, or a successful proposal ends the run
it("only the current generation posts its proposal, with its run's author, while the run keeps working", async () => {
  const deps = makeTestDeps();
  const { auth } = await ownerOfNewWorkspace(deps, ada);
  const scene = await workingPersonalRun(deps, auth);
  await deps.db.transaction((tx) => incrementPermissionsVersion(tx, auth, scene.conversationId));
  const fresh = await beginGeneration(deps, auth, { runId: scene.runId });
  if (!fresh.ok) throw new Error(fresh.error.code);
  const eventId = randomUUID();
  expect(await proposeCreation(deps, auth, { ...scene, eventId, draft: REFUNDS })).toEqual({
    ok: false,
    error: { code: "permissions_changed" },
  });
  expect(await proposeCreation(deps, auth, { ...scene, ...fresh.value, eventId, draft: REFUNDS })).toEqual({
    ok: true,
    value: { proposalId: eventId, dropped: 0 },
  });
  const read = await listRoomEvents(deps, auth, { roomId: scene.conversationId, after: 0, limit: 10 });
  expect(read.ok && read.value.events.map((event) => event.type)).toEqual([
    "message.posted",
    "run.state_changed",
    "run.state_changed",
    "creation.proposed",
  ]);
  expect(read.ok && read.value.events.at(-1)?.author).toEqual({ type: "agent", id: scene.agentId });
  expect(await readRunStart(deps, auth, scene.runId)).toMatchObject({ activeInRoom: 1 });
  expect(await skillNames(deps, auth)).toEqual([]);
});

// fails if: the gate reads the permission version before acquiring the conversation's lock
it("the proposal checks the permission version after waiting for the conversation's lock", async () => {
  const deps = makeTestDeps();
  const { auth } = await ownerOfNewWorkspace(deps, ada);
  const scene = await workingPersonalRun(deps, auth);
  const client = await testWorker().db.$client.connect();
  try {
    await client.query("begin");
    await client.query("select id from room where id = $1 for update", [scene.conversationId]);
    const { pending } = await startAndWait(1, () =>
      proposeCreation(deps, auth, { ...scene, eventId: randomUUID(), draft: REFUNDS }),
    );
    await client.query("update room set permissions_version = permissions_version + 1 where id = $1", [
      scene.conversationId,
    ]);
    await client.query("commit");
    expect(await pending).toEqual({ ok: false, error: { code: "permissions_changed" } });
    expect(await typesIn(deps, auth, scene.conversationId)).toEqual([]);
    expect(await readRunStart(deps, auth, scene.runId)).toMatchObject({ activeInRoom: 1 });
  } finally {
    await client.query("rollback");
    client.release();
  }
});

// fails if: deleting the conversation between the run lookup and its lock leaks or posts a proposal
it("a conversation deleted before the proposal acquires its lock stays not found", async () => {
  const deps = makeTestDeps();
  const { auth } = await ownerOfNewWorkspace(deps, ada);
  const scene = await workingPersonalRun(deps, auth);
  const { deletion, publication } = await holdingRoom(scene.conversationId, async () => {
    const deletion = await startAndWait(1, () =>
      deleteConversation(deps, auth, { conversationId: scene.conversationId }),
    );
    const publication = await startAndWait(2, () =>
      proposeCreation(deps, auth, { ...scene, eventId: randomUUID(), draft: REFUNDS }),
    );
    return { deletion: deletion.pending, publication: publication.pending };
  });
  expect((await deletion).ok).toBe(true);
  expect(await publication).toEqual({ ok: false, error: { code: "conversation_not_found" } });
  expect(await skillNames(deps, auth)).toEqual([]);
});

// fails if: a caller can use a missing run or the run of another workspace as the proposal's authority
it("missing runs and another workspace's runs disclose and write nothing", async () => {
  const deps = makeTestDeps();
  const { auth } = await ownerOfNewWorkspace(deps, ada);
  const other = await ownerOfNewWorkspace(deps, tess);
  const scene = await workingPersonalRun(deps, other.auth);
  for (const runId of [randomUUID(), scene.runId])
    expect(
      await proposeCreation(deps, auth, { runId, permissionsVersion: 0, eventId: randomUUID(), draft: REFUNDS }),
    ).toEqual({ ok: false, error: { code: "conversation_not_found" } });
  expect(await typesIn(deps, other.auth, scene.conversationId)).toEqual([]);
});

// fails if: a queued run or one with no captured generation writes agent output
it.each([false, true])("a run without a captured generation proposes nothing, working=$0", async (working) => {
  const deps = makeTestDeps();
  const { auth } = await ownerOfNewWorkspace(deps, ada);
  const scene = await queuedPersonalRun(deps, auth);
  if (working) expect((await changeRunState(deps, auth, { runId: scene.runId, status: "working" })).ok).toBe(true);
  expect(
    await proposeCreation(deps, auth, { ...scene, permissionsVersion: 0, eventId: randomUUID(), draft: REFUNDS }),
  ).toEqual({ ok: false, error: { code: "conversation_not_found" } });
  const read = await listRoomEvents(deps, auth, {
    roomId: scene.conversationId,
    after: working ? 3 : scene.after,
    limit: 10,
  });
  expect(read.ok && read.value.events).toEqual([]);
});

// fails if: an invocation after Stop or the final reply can still publish a new proposal
it.each(["stopped", "finished"])("a %s run proposes nothing", async (state) => {
  const deps = makeTestDeps();
  const { auth } = await ownerOfNewWorkspace(deps, ada);
  const scene = await workingPersonalRun(deps, auth);
  const ended =
    state === "stopped"
      ? await stopRun(deps, auth, { roomId: scene.conversationId, runId: scene.runId, eventId: randomUUID() })
      : await postRunReply(deps, auth, {
          runId: scene.runId,
          text: "Done",
          permissionsVersion: scene.permissionsVersion,
        });
  expect(ended.ok).toBe(true);
  expect(await proposeCreation(deps, auth, { ...scene, eventId: randomUUID(), draft: REFUNDS })).toEqual({
    ok: false,
    error: { code: "conversation_not_found" },
  });
  const read = await listRoomEvents(deps, auth, { roomId: scene.conversationId, after: scene.after, limit: 10 });
  expect(read.ok && read.value.events.some((event) => event.type === "creation.proposed")).toBe(false);
});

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

async function conversationOf(deps: TestDeps, auth: Auth) {
  return workingPersonalRun(deps, auth);
}

async function proposed(deps: TestDeps, auth: Auth, draft: typeof REFUNDS = REFUNDS) {
  const scene = await conversationOf(deps, auth);
  const { runId, permissionsVersion } = scene;
  const made = await proposeCreation(deps, auth, {
    runId,
    permissionsVersion,
    eventId: randomUUID(),
    draft,
  });
  if (!made.ok) throw new Error(made.error.code);
  return { ...scene, proposalId: made.value.proposalId };
}

const typesIn = async (deps: TestDeps, auth: Auth, roomId: string) => {
  const read = await listRoomEvents(deps, auth, { roomId, after: 3, limit: 100 });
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

  const scene = await conversationOf(deps, auth);
  const { conversationId, runId, permissionsVersion } = scene;
  const made = await proposeCreation(deps, auth, {
    runId,
    permissionsVersion,
    eventId: randomUUID(),
    draft: { ...REFUNDS, toolIds: [linear, elsewhere, "not-an-id"] },
  });

  expect(made).toMatchObject({ ok: true, value: { dropped: 2 } });
  const read = await listRoomEvents(deps, auth, { roomId: conversationId, after: 3, limit: 10 });
  if (!read.ok) throw new Error(read.error.code);
  const [event] = read.value.events;
  if (event?.type !== "creation.proposed") throw new Error("no proposal");
  expect(event.payload.proposal.tools).toEqual([{ id: linear, name: "Linear" }]);
});

// fails if: a person who may not manage Skills gets a proposal, or a proposal lands in a Room
it("only who may create gets a proposal, and only in their own conversation", async () => {
  const deps = makeTestDeps();
  const { auth } = await ownerOfNewWorkspace(deps, ada);
  // #996: a new workspace lets everyone create Skills; these are about who may not.
  await setCreationRule(deps, auth, "skillCreation", "owners");
  const member = await personIn(deps, auth.workspaceId, mia, "member");

  const hers = await conversationOf(deps, member.auth);
  expect(
    await proposeCreation(deps, member.auth, {
      runId: hers.runId,
      permissionsVersion: hers.permissionsVersion,
      eventId: randomUUID(),
      draft: REFUNDS,
    }),
  ).toEqual({ ok: false, error: { code: "forbidden" } });
  expect(await proposeCreation(deps, auth, { ...hers, eventId: randomUUID(), draft: REFUNDS })).toEqual({
    ok: false,
    error: { code: "conversation_not_found" },
  });
  expect(await typesIn(deps, member.auth, hers.conversationId)).toEqual([]);
});

// fails if: a field past the Skill's limits becomes a proposal the person could not save
it("a proposal with a field a Skill cannot hold is refused", async () => {
  const deps = makeTestDeps();
  const { auth } = await ownerOfNewWorkspace(deps, ada);
  const scene = await conversationOf(deps, auth);
  const { runId, permissionsVersion } = scene;

  const made = await proposeCreation(deps, auth, {
    runId,
    permissionsVersion,
    eventId: randomUUID(),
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
  // #996: a new workspace lets everyone create Skills; these are about who may not.
  await setCreationRule(deps, auth, "skillCreation", "owners");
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
  // #996: a new workspace lets everyone create Skills; these are about who may not.
  await setCreationRule(deps, auth, "skillCreation", "owners");
  const other = await personIn(deps, auth.workspaceId, uma, "owner");
  const { conversationId, proposalId } = await proposed(deps, other.auth);
  await acceptCreationProposal(deps, other.auth, { conversationId, proposalId });
  await changeWorkspaceRole(deps, auth, { userId: other.auth.userId, role: "member" });

  expect(await acceptCreationProposal(deps, other.auth, { conversationId, proposalId })).toEqual({
    ok: false,
    error: { code: "forbidden" },
  });
});

// fails if: the idempotency conflict is read before the current permission is checked
it("losing the role also refuses Create after the proposal was declined", async () => {
  const deps = makeTestDeps();
  const { auth } = await ownerOfNewWorkspace(deps, ada);
  // #996: a new workspace lets everyone create Skills; these are about who may not.
  await setCreationRule(deps, auth, "skillCreation", "owners");
  const other = await personIn(deps, auth.workspaceId, uma, "owner");
  const ref = await proposed(deps, other.auth);
  expect(await declineCreationProposal(deps, other.auth, ref)).toEqual({ ok: true, value: undefined });
  await changeWorkspaceRole(deps, auth, { userId: other.auth.userId, role: "member" });
  expect(await acceptCreationProposal(deps, other.auth, ref)).toEqual({ ok: false, error: { code: "forbidden" } });
});

// fails if: a resend reveals the created Skill after permission was revoked between commit and response
it("a resend rechecks the role when it reads its Skill after the transaction", async () => {
  const deps = makeTestDeps();
  const { auth } = await ownerOfNewWorkspace(deps, ada);
  // #996: a new workspace lets everyone create Skills; these are about who may not.
  await setCreationRule(deps, auth, "skillCreation", "owners");
  const other = await personIn(deps, auth.workspaceId, uma, "owner");
  const ref = await proposed(deps, other.auth);
  expect((await acceptCreationProposal(deps, other.auth, ref)).ok).toBe(true);
  const committed = Promise.withResolvers<void>();
  const continueResponse = Promise.withResolvers<void>();
  // This barrier changes scheduling only: the transaction and every read still execute on the real Postgres.
  const db = new Proxy(deps.db, {
    get(target, key, receiver) {
      if (key !== "transaction") return Reflect.get(target, key, receiver);
      return async (...args: Parameters<typeof target.transaction>) => {
        const result = await target.transaction(...args);
        committed.resolve();
        await continueResponse.promise;
        return result;
      };
    },
  });
  const response = acceptCreationProposal({ ...deps, db }, other.auth, ref);
  try {
    await committed.promise;
    expect((await changeWorkspaceRole(deps, auth, { userId: other.auth.userId, role: "member" })).ok).toBe(true);
  } finally {
    continueResponse.resolve();
  }
  expect(await response).toEqual({ ok: false, error: { code: "forbidden" } });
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

const toolInput = (scene: { runId: string; permissionsVersion: number }, step: () => boolean = () => true) => ({
  runId: scene.runId,
  permissionsVersion: scene.permissionsVersion,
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

// fails if: the model is told it cannot create instead of being told to regenerate after the gate refuses
it("the proposal tool explains a changed permission snapshot without claiming a proposal was posted", async () => {
  const deps = makeTestDeps();
  const { auth } = await ownerOfNewWorkspace(deps, ada);
  const scene = await workingPersonalRun(deps, auth);
  const tool = await proposeTool(deps, auth, { ...toolInput(scene), permissionsVersion: scene.permissionsVersion + 1 });
  expect(await tool.execute(ARGS, signal)).toEqual({
    content: "Nothing was proposed: permissions changed. Generate a new proposal from the current permissions.",
    resultCount: 0,
  });
  expect(await typesIn(deps, auth, scene.conversationId)).toEqual([]);
});

// fails if: the tool creates, a retried step proposes twice, or the model is told something was created
it("the tool of Metis writes one proposal per configuration of a run and creates nothing", async () => {
  const deps = makeTestDeps();
  const { auth } = await ownerOfNewWorkspace(deps, ada);
  const scene = await conversationOf(deps, auth);
  const { conversationId } = scene;
  const tool = await proposeTool(deps, auth, toolInput(scene));

  const first = await tool.execute(ARGS, signal);
  await tool.execute(ARGS, signal);
  await tool.execute({ ...ARGS, name: "Refunds, shorter" }, signal);

  expect(first.content).toContain("Nothing was created");
  expect(await typesIn(deps, auth, conversationId)).toEqual(["creation.proposed", "creation.proposed"]);
  expect(await skillNames(deps, auth)).toEqual([]);
});

// fails if: the encoding changes the identity of a proposal on a retried run after deployment (ADR-0040)
it("a retried configuration keeps its proposal id across deployments", async () => {
  const deps = makeTestDeps();
  const { auth } = await ownerOfNewWorkspace(deps, ada);
  const scene = await conversationOf(deps, auth);
  const { conversationId, runId } = scene;
  const tool = await proposeTool(deps, auth, {
    ...toolInput(scene),
  });
  await tool.execute(ARGS, signal);
  const read = await listRoomEvents(deps, auth, { roomId: conversationId, after: 3, limit: 10 });
  // A literal configuration digest pins the hex encoding across deployments; the namespace uses this real run.
  const bytes = createHash("sha256")
    .update(`creation.proposed:${runId}:c584587237dae0f66b2940060572e66be100b45460ba801e25fd8e2e0d212a9b`)
    .digest()
    .subarray(0, 16);
  bytes[6] = ((bytes[6] ?? 0) & 15) | 128;
  bytes[8] = ((bytes[8] ?? 0) & 63) | 128;
  const hex = bytes.toString("hex");
  const expectedId = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  expect(read.ok && read.value.events.map((event) => event.eventId)).toEqual([expectedId]);
});

// fails if: Create announces the wrong Room or sequence, so another tab never reads the decision
it("Create announces the committed decision to the conversation's other readers", async () => {
  const deps = makeTestDeps();
  const { auth } = await ownerOfNewWorkspace(deps, ada);
  const ref = await proposed(deps, auth);
  const received = Promise.withResolvers<string>();
  const stop = await deps.redis.subscribe(roomChannel(ref.conversationId), received.resolve);
  try {
    expect((await acceptCreationProposal(deps, auth, ref)).ok).toBe(true);
    expect(JSON.parse(await received.promise)).toEqual({ roomId: ref.conversationId, seq: 5 });
    expect(await typesIn(deps, auth, ref.conversationId)).toEqual(["creation.proposed", "creation.completed"]);
  } finally {
    await stop();
  }
});

// fails if: a failed Skill write is accepted, swallowed, or leaves a decision behind
it.each([
  {
    name: "a name constraint",
    statement: "raise unique_violation using constraint = 'skill_workspace_id_name_active_key'",
    conflict: true,
  },
  { name: "an unrelated database failure", statement: "raise exception 'skill rejected by the test'", conflict: false },
])("Create rolls back on $name and only translates the name conflict", async ({ statement, conflict }) => {
  const deps = makeTestDeps();
  const { auth } = await ownerOfNewWorkspace(deps, ada);
  const ref = await proposed(deps, auth);
  const client = await testWorker().db.$client.connect();
  try {
    // The test worker's own Postgres refuses the insert, exercising the real driver error and transaction.
    await client.query(`create function reject_proposed_skill() returns trigger language plpgsql as $$
      begin ${statement}; end $$;
      create trigger reject_proposed_skill before insert on skill for each row execute function reject_proposed_skill();`);
    if (conflict)
      expect(await acceptCreationProposal(deps, auth, ref)).toEqual({ ok: false, error: { code: "skill_name_taken" } });
    else await expect(acceptCreationProposal(deps, auth, ref)).rejects.toThrow();
    expect(await typesIn(deps, auth, ref.conversationId)).toEqual(["creation.proposed"]);
    expect(await skillNames(deps, auth)).toEqual([]);
  } finally {
    await client.query("drop trigger if exists reject_proposed_skill on skill");
    await client.query("drop function if exists reject_proposed_skill()");
    client.release();
  }
});

// fails if: a database trigger suppresses the version write and Create commits an unreadable Skill
it("Create refuses an inserted Skill whose version was not written", async () => {
  const deps = makeTestDeps();
  const { auth } = await ownerOfNewWorkspace(deps, ada);
  const ref = await proposed(deps, auth);
  const client = await testWorker().db.$client.connect();
  try {
    await client.query(`create function omit_proposed_version() returns trigger language plpgsql as $$
      begin return null; end $$;
      create trigger omit_proposed_version before insert on skill_version for each row execute function omit_proposed_version();`);
    await expect(acceptCreationProposal(deps, auth, ref)).rejects.toThrow("A Skill just written was not found");
    expect(await typesIn(deps, auth, ref.conversationId)).toEqual(["creation.proposed"]);
    expect(await skillNames(deps, auth)).toEqual([]);
  } finally {
    await client.query("drop trigger if exists omit_proposed_version on skill_version");
    await client.query("drop function if exists omit_proposed_version()");
    client.release();
  }
});

// fails if: the model reads Tools outside the person's list, or its ids do not come back to their bare form
it("the tool lists the person's Tools by public id, and takes them back", async () => {
  const deps = withServer();
  const { auth } = await ownerOfNewWorkspace(deps, ada);
  const linear = await toolIn(deps, auth, "Linear");
  const other = await ownerOfNewWorkspace(deps, tess);
  await toolIn(deps, other.auth, "Globex Linear");
  const scene = await conversationOf(deps, auth);
  const { conversationId } = scene;
  const tool = await proposeTool(deps, auth, toolInput(scene));

  expect(tool.description).toContain(`tool_${linear}`);
  expect(tool.description).not.toContain("Globex Linear");
  await tool.execute({ ...ARGS, toolIds: [`tool_${linear}`, "tool_00000000-0000-7000-8000-000000000000"] }, signal);

  const read = await listRoomEvents(deps, auth, { roomId: conversationId, after: 3, limit: 10 });
  if (!read.ok) throw new Error(read.error.code);
  const [event] = read.value.events;
  if (event?.type !== "creation.proposed") throw new Error("no proposal");
  expect(event.payload.proposal.tools).toEqual([{ id: linear, name: "Linear" }]);
});

// fails if: who may not create a Skill is offered the tool, or a model's bad field is written
it("who may not create is not offered the tool, and a bad field is told back to the model", async () => {
  const deps = makeTestDeps();
  const { auth } = await ownerOfNewWorkspace(deps, ada);
  // #996: a new workspace lets everyone create Skills; these are about who may not.
  await setCreationRule(deps, auth, "skillCreation", "owners");
  const member = await personIn(deps, auth.workspaceId, mia, "member");
  const hers = await conversationOf(deps, member.auth);
  expect(await proposeSkillTools(deps, member.auth, toolInput(hers))).toEqual([]);

  const scene = await conversationOf(deps, auth);
  const { conversationId } = scene;
  const tool = await proposeTool(deps, auth, toolInput(scene));
  const refused = await tool.execute({ ...ARGS, instructions: "" }, signal);

  expect(refused).toMatchObject({ resultCount: 0 });
  expect(refused.content).toContain("instructions");
  expect(await typesIn(deps, auth, conversationId)).toEqual([]);
});

// fails if: the proposal does not count as a step of the run
it("the tool respects the run's step limit", async () => {
  const deps = makeTestDeps();
  const { auth } = await ownerOfNewWorkspace(deps, ada);
  const scene = await conversationOf(deps, auth);
  const { conversationId } = scene;
  const tool = await proposeTool(
    deps,
    auth,
    toolInput(scene, () => false),
  );

  expect(await tool.execute(ARGS, signal)).toEqual({ content: "The run reached its step limit.", resultCount: 0 });
  expect(await typesIn(deps, auth, conversationId)).toEqual([]);
});

it("two proposals in the same conversation have independent decisions and keep their Tools", async () => {
  const deps = withServer();
  const { auth } = await ownerOfNewWorkspace(deps, ada);
  const toolId = await toolIn(deps, auth, "Linear");
  const scene = await conversationOf(deps, auth);
  const { conversationId, runId, permissionsVersion } = scene;
  const proposalIds = [randomUUID(), randomUUID()];
  for (const [index, eventId] of proposalIds.entries()) {
    expect(
      (
        await proposeCreation(deps, auth, {
          runId,
          permissionsVersion,
          eventId,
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
  const read = await listRoomEvents(deps, auth, { roomId: conversationId, after: 3, limit: 10 });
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
  expect(deps.logger.lines.filter((line) => line.msg === "creation proposal declined")).toHaveLength(1);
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
  expect(
    await proposeCreation(deps, auth, {
      runId: ref.runId,
      permissionsVersion: ref.permissionsVersion,
      eventId: ref.requestEventId,
      draft: { ...REFUNDS, name: "Changed" },
    }),
  ).toEqual({ ok: false, error: { code: "conversation_not_found" } });
  expect(
    await proposeCreation(deps, auth, {
      runId: randomUUID(),
      permissionsVersion: ref.permissionsVersion,
      eventId: randomUUID(),
      draft: REFUNDS,
    }),
  ).toEqual({ ok: false, error: { code: "conversation_not_found" } });
  await deleteConversation(deps, auth, { conversationId: ref.conversationId });
  expect(
    await proposeCreation(deps, auth, {
      runId: ref.runId,
      permissionsVersion: ref.permissionsVersion,
      eventId: randomUUID(),
      draft: REFUNDS,
    }),
  ).toEqual({ ok: false, error: { code: "conversation_not_found" } });
});

it("the model receives required fields and the limits it must respect", async () => {
  const deps = makeTestDeps();
  const { auth } = await ownerOfNewWorkspace(deps, ada);
  const scene = await conversationOf(deps, auth);
  const { conversationId } = scene;
  const input = toolInput(scene);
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
  expect(await tool.execute({ ...ARGS, toolIds: [null, ""] }, signal)).toEqual({
    content:
      "The person now sees the proposal and decides on it. Nothing was created. 1 Tool ids were not in your list and were left out.",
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
