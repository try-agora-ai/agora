import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { heldPlanWithCredits, spendCredits } from "../../testing/billing.ts";
import { directSignInOf, makeTestDeps } from "../../testing/deps.ts";
import { FakeAgentRuntime } from "../../testing/fakes/agent-runtime.ts";
import { FakeModelProvider } from "../../testing/fakes/model-provider.ts";
import { FakePaymentProvider } from "../../testing/fakes/payment-provider.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { archiveAgent } from "../agents/index.ts";
import { findCreditBalance, grantCredits } from "../billing/index.ts";
import { entryAccess } from "../library/index.ts";
import {
  addRoomMember,
  changeRoomWelcome,
  getRoom,
  listRoomEvents,
  postMessage,
  removeRoomMember,
} from "../rooms/index.ts";
import {
  buildRunContext,
  changeRunState,
  generateRunReply,
  postMessageAndRequestRuns,
  postRunReply,
  queueWelcomeRun,
  retryRun,
} from "../runs/index.ts";
import { createTeamFromTemplate } from "./create-team.ts";
import { createWorkspaceWithOnboarding } from "./onboarding.ts";
import { sweepOnboarding } from "./onboarding-sweep.ts";
import { addRoomMemberAndWelcome, joinRoomAndWelcome } from "./welcome.ts";

// #1411 (ADR-0171): the team's lead agent welcomes the team Room when it is born, and each person who enters it for the
// first time, by a run of its own, once per Room and person.

type TestDeps = ReturnType<typeof testDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea Lima" };
const cid = { subject: "google-cid", email: "cid@acme.test", name: "Cid" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };

const RESERVE = 5_000;

function testDeps(overrides: Parameters<typeof makeTestDeps>[0] = {}) {
  return makeTestDeps({
    modelProviders: [new FakeModelProvider([{ id: "gpt-6-luna", name: "GPT-6 Luna", provider: "openai" }])],
    ...overrides,
  });
}

async function ownerOf(deps: TestDeps, account: typeof ada, name = "Acme"): Promise<AuthContext> {
  const { userId } = await directSignInOf(deps).createPerson(account);
  const created = await createWorkspaceWithOnboarding(deps, { user: { id: userId } }, { name });
  if (!created.ok) throw new Error(created.error.code);
  return { userId, workspaceId: created.value.id, role: "owner" };
}

/** Spends the workspace's Trial credits down to `millicredits`. */
async function leaveCredits(deps: TestDeps, owner: AuthContext, millicredits: number) {
  const available = (await findCreditBalance(deps, owner))?.availableMillicredits ?? 0;
  await spendCredits(deps, owner, available - millicredits);
  expect((await findCreditBalance(deps, owner))?.availableMillicredits).toBe(millicredits);
}

/** The Product team of `owner`'s workspace: its Room, led by PM. */
async function productTeam(deps: TestDeps, owner: AuthContext) {
  const created = await createTeamFromTemplate(deps, owner, { templateId: "product" });
  if (!created.ok) throw new Error(created.error.code);
  const roomId = created.value.roomId;
  if (roomId === null) throw new Error("the team has no Room");
  const room = await getRoom(deps, owner, roomId);
  if (!room.ok) throw new Error(room.error.code);
  const lead = created.value.agents.find((agent) => agent.name === "PM");
  if (!lead) throw new Error("the team has no PM");
  return { roomId, leadId: lead.id };
}

async function addMember(deps: TestDeps, admin: AuthContext, roomId: string, userId: string) {
  const added = await addRoomMemberAndWelcome(deps, admin, { roomId, eventId: randomUUID(), userId }, entryAccess);
  if (!added.ok) throw new Error(added.error.code);
  return added.value.event.seq;
}

/** The welcome runs launched, by who they greet: the run's requester is the person welcomed. */
const welcomed = (deps: TestDeps) => deps.runLauncher.launched.map((run) => run.requestedBy);

async function runStates(deps: TestDeps, auth: AuthContext, roomId: string) {
  const listed = await listRoomEvents(deps, auth, { roomId, limit: 100 });
  if (!listed.ok) throw new Error(listed.error.code);
  return listed.value.events.flatMap((event) =>
    event.type === "run.state_changed" ? [{ status: event.payload.status, agentId: event.payload.agentId }] : [],
  );
}

const welcomeLines = (deps: TestDeps) =>
  deps.logger.lines.filter((line) => line.msg === "room welcome").map((line) => line.outcome);

// fails if: the team's Room is born without the lead greeting its creator, or another agent of the team greets instead
it("a new team Room gets one welcome run, of its lead, for the person who created it", async () => {
  const deps = testDeps();
  const owner = await ownerOf(deps, ada);

  const { roomId, leadId } = await productTeam(deps, owner);

  expect(welcomed(deps)).toEqual([owner.userId]);
  expect(deps.runLauncher.launched[0]?.agentId).toBe(leadId);
  expect(await runStates(deps, owner, roomId)).toEqual([{ status: "queued", agentId: leadId }]);
  expect(welcomeLines(deps)).toEqual(["queued"]);
});

// fails if: a person added to a team Room is not greeted, is greeted twice, or applying the template again greets again
it("a person entering a team Room is welcomed once: entering again, or applying the template again, welcomes nobody", async () => {
  const deps = testDeps();
  const owner = await ownerOf(deps, ada);
  const { roomId } = await productTeam(deps, owner);
  const { auth: beaAuth } = await personIn(deps, owner.workspaceId, bea, "member");

  await addMember(deps, owner, roomId, beaAuth.userId);
  const removed = await removeRoomMember(deps, owner, { roomId, eventId: randomUUID(), userId: beaAuth.userId });
  if (!removed.ok) throw new Error(removed.error.code);
  await addMember(deps, owner, roomId, beaAuth.userId);
  await createTeamFromTemplate(deps, owner, { templateId: "product" });

  expect(welcomed(deps)).toEqual([owner.userId, beaAuth.userId]);
  expect(welcomeLines(deps)).toEqual(["queued", "queued", "already_welcomed", "already_welcomed"]);
});

// fails if: an Owner who joins a team Room by "Join Room" is not greeted
it("an Owner who joins a team Room themself is welcomed", async () => {
  const deps = testDeps();
  const owner = await ownerOf(deps, ada);
  const { roomId } = await productTeam(deps, owner);
  const { auth: cidAuth } = await personIn(deps, owner.workspaceId, cid, "owner");

  const joined = await joinRoomAndWelcome(deps, cidAuth, { roomId, eventId: randomUUID() }, entryAccess);
  if (!joined.ok) throw new Error(joined.error.code);

  expect(welcomed(deps)).toEqual([owner.userId, cidAuth.userId]);
});

// fails if: the Room's switch does not stop the welcome, or a non-admin can turn it off
it("with Welcome new members off, a person entering gets no welcome; a member who is not admin cannot turn it off", async () => {
  const deps = testDeps();
  const owner = await ownerOf(deps, ada);
  const { roomId } = await productTeam(deps, owner);
  const { auth: beaAuth } = await personIn(deps, owner.workspaceId, bea, "member");
  const { auth: cidAuth } = await personIn(deps, owner.workspaceId, cid, "member");
  await addMember(deps, owner, roomId, cidAuth.userId);

  const refused = await changeRoomWelcome(deps, cidAuth, { roomId, welcomeNewMembers: false });
  const off = await changeRoomWelcome(deps, owner, { roomId, welcomeNewMembers: false });
  await addMember(deps, owner, roomId, beaAuth.userId);

  expect(refused).toEqual({ ok: false, error: { code: "not_room_admin" } });
  expect(off).toEqual({ ok: true, value: { welcomeNewMembers: false } });
  expect(welcomed(deps)).toEqual([owner.userId, cidAuth.userId]);
  expect(welcomeLines(deps).at(-1)).toBe("switched_off");
  const room = await getRoom(deps, owner, roomId);
  expect(room.ok && room.value.welcomeNewMembers).toBe(false);
});

// fails if: a workspace without credits gets a welcome run, or a refusal line in the Room
it("with the switch on and no credits, nobody is welcomed and the Room shows no line of it", async () => {
  const deps = testDeps({ billing: { enforcement: "on", runReserveMillicredits: RESERVE } });
  const owner = await ownerOf(deps, ada);
  await leaveCredits(deps, owner, RESERVE - 1);

  const { roomId } = await productTeam(deps, owner);

  expect(welcomed(deps)).toEqual([]);
  expect(await runStates(deps, owner, roomId)).toEqual([]);
  expect(welcomeLines(deps)).toEqual(["no_credits"]);
});

// fails if: the welcome is not reserved as any run is, so a workspace with credits for one run welcomes two people
it("with credits for one run, the welcome reserves them, and the next person is not welcomed", async () => {
  const deps = testDeps({ billing: { enforcement: "on", runReserveMillicredits: RESERVE } });
  const owner = await ownerOf(deps, ada);
  await leaveCredits(deps, owner, RESERVE);
  const { roomId } = await productTeam(deps, owner);
  const { auth: beaAuth } = await personIn(deps, owner.workspaceId, bea, "member");

  await addMember(deps, owner, roomId, beaAuth.userId);

  expect(welcomed(deps)).toEqual([owner.userId]);
  expect(welcomeLines(deps)).toEqual(["queued", "no_credits"]);
});

// fails if: a welcome in one workspace marks or reaches a person of another, or a team Room of one welcomes the other's
it("two workspaces welcome their own people only", async () => {
  const deps = testDeps();
  const acme = await ownerOf(deps, ada, "Acme");
  const globex = await ownerOf(deps, linus, "Globex");

  const acmeTeam = await productTeam(deps, acme);
  const globexTeam = await productTeam(deps, globex);

  expect(welcomed(deps)).toEqual([acme.userId, globex.userId]);
  const [acmeRun, globexRun] = deps.runLauncher.launched;
  expect([acmeRun?.workspaceId, acmeRun?.roomId]).toEqual([acme.workspaceId, acmeTeam.roomId]);
  expect([globexRun?.workspaceId, globexRun?.roomId]).toEqual([globex.workspaceId, globexTeam.roomId]);
  expect(await runStates(deps, globex, acmeTeam.roomId).catch((error: Error) => error.message)).toBe("room_not_found");
});

// fails if: the welcome reads the Room's history, has tools, or does not greet the person by name with a first task
it("the welcome run reads only the person, the Room and a first task, has no tools, and its text stays out of the logs", async () => {
  const deps = testDeps();
  const owner = await ownerOf(deps, ada);
  const { roomId } = await productTeam(deps, owner);
  const secret = "The launch date is March 3rd";
  const message = await postMessage(deps, owner, { roomId, eventId: randomUUID(), text: secret });
  if (!message.ok) throw new Error(message.error.code);
  const { auth: beaAuth } = await personIn(deps, owner.workspaceId, bea, "member");
  await addMember(deps, owner, roomId, beaAuth.userId);
  const welcome = deps.runLauncher.launched.at(-1);
  if (!welcome) throw new Error("no welcome run");

  const context = await buildRunContext(deps, beaAuth, { runId: welcome.runId, contextTokens: 100_000 });
  if (!context.ok) throw new Error(context.error.code);
  const reply = "Welcome aboard! I am PM, and I can help you choose what to build next.";
  const runtime = new FakeAgentRuntime().willReply(reply);
  await changeRunState(deps, beaAuth, { runId: welcome.runId, status: "working" });
  const generated = await generateRunReply({ ...deps, agentRuntime: runtime }, beaAuth, {
    runId: welcome.runId,
    contextTokens: 100_000,
    runWait: { pollMs: 2_000, maxMs: 600_000 },
    searchTopK: { fallback: 8, byModel: {} },
    signal: new AbortController().signal,
    limits: { maxSteps: 64, maxActiveMs: 1_800_000, maxCostMicroUsd: 5_000_000 },
    spent: { steps: 0, activeMs: 0, costMicroUsd: 0 },
    onSpent: () => undefined,
    unknownUsageCalls: 0,
    onProgress: () => undefined,
  });
  if (!generated.ok || generated.value.kind !== "finished") throw new Error("the welcome was not generated");
  const posted = await postRunReply(deps, beaAuth, { runId: welcome.runId, text: generated.value.text });

  const read = [context.value.systemPrompt, context.value.contextSuffix, ...context.value.messages].join("\n");
  expect(read).not.toContain(secret);
  expect(context.value.messages).toHaveLength(1);
  expect(context.value.messages[0]).toContain("Bea Lima");
  expect(context.value.messages[0]).toContain(
    "what are the three problems our customers have that we should solve next?",
  );
  expect(runtime.toolsOffered).toEqual([[]]);
  expect(posted.ok).toBe(true);
  expect(JSON.stringify(deps.logger.lines)).not.toContain(reply);
  expect(JSON.stringify(deps.logger.lines)).not.toContain("Bea Lima");
});

// fails if: the welcome's run counts as a person's request answered, the first value of #1414
it("an answered welcome is not the workspace's first value", async () => {
  const deps = testDeps();
  const owner = await ownerOf(deps, ada);
  await productTeam(deps, owner);
  const welcome = deps.runLauncher.launched[0];
  if (!welcome) throw new Error("no welcome run");
  await changeRunState(deps, owner, { runId: welcome.runId, status: "working" });
  const posted = await postRunReply(deps, owner, { runId: welcome.runId, text: "Welcome, Ada!" });
  if (!posted.ok) throw new Error(posted.error.code);

  const swept = await sweepOnboarding(deps);

  expect(swept.firstValues).toEqual([]);
});

/** Generates `runId`'s reply as `auth`, with a model that answers `text`. */
async function generate(deps: TestDeps, auth: AuthContext, runId: string, text = "Welcome!") {
  return generateRunReply({ ...deps, agentRuntime: new FakeAgentRuntime().willReply(text) }, auth, {
    runId,
    contextTokens: 100_000,
    runWait: { pollMs: 2_000, maxMs: 600_000 },
    searchTopK: { fallback: 8, byModel: {} },
    signal: new AbortController().signal,
    limits: { maxSteps: 64, maxActiveMs: 1_800_000, maxCostMicroUsd: 5_000_000 },
    spent: { steps: 0, activeMs: 0, costMicroUsd: 0 },
    onSpent: () => undefined,
    unknownUsageCalls: 0,
    onProgress: () => undefined,
  });
}

/** The welcome `runId` fails, and `auth` clicks "Try again": the run that repeats it. */
async function failAndRetry(deps: TestDeps, auth: AuthContext, roomId: string, runId: string) {
  await changeRunState(deps, auth, { runId, status: "working" });
  await changeRunState(deps, auth, { runId, status: "failed", outcome: "model_unavailable" });
  const retried = await retryRun(deps, auth, { roomId, runId });
  if (!retried.ok) throw new Error(retried.error.code);
  return retried.value.runId;
}

/** Bea, added to the Product team's Room by Ada, and the run of her welcome. */
async function beaWelcomed(deps: TestDeps) {
  const owner = await ownerOf(deps, ada);
  const team = await productTeam(deps, owner);
  const { auth: beaAuth } = await personIn(deps, owner.workspaceId, bea, "member");
  await addMember(deps, owner, team.roomId, beaAuth.userId);
  const run = deps.runLauncher.launched.at(-1);
  if (run?.requestedBy !== beaAuth.userId) throw new Error("Bea was not welcomed");
  return { owner, beaAuth, ...team, runId: run.runId };
}

// fails if: a welcome already queued still calls the model or posts after the Room's switch went off, or after the
// person greeted left the Room while an admin's "Try again" asks for it
it("a queued welcome does not answer once the switch is off, nor once the person greeted left the Room", async () => {
  const deps = testDeps();
  const { owner, beaAuth, roomId, runId } = await beaWelcomed(deps);
  const retried = await failAndRetry(deps, owner, roomId, runId);
  const removed = await removeRoomMember(deps, owner, { roomId, eventId: randomUUID(), userId: beaAuth.userId });
  if (!removed.ok) throw new Error(removed.error.code);
  await changeRunState(deps, owner, { runId: retried, status: "working" });

  const afterLeaving = await generate(deps, owner, retried);

  const { auth: cidAuth } = await personIn(deps, owner.workspaceId, cid, "member");
  await addMember(deps, owner, roomId, cidAuth.userId);
  const cidRun = deps.runLauncher.launched.at(-1)?.runId ?? "";
  await changeRoomWelcome(deps, owner, { roomId, welcomeNewMembers: false });
  await changeRunState(deps, cidAuth, { runId: cidRun, status: "working" });
  const afterOff = await generate(deps, cidAuth, cidRun);

  expect(afterLeaving).toEqual({ ok: false, error: { code: "requester_lost_access" } });
  expect(afterOff).toEqual({ ok: false, error: { code: "agent_not_in_room" } });
});

// fails if: a "Try again" of a "Try again" of a welcome reads the Room, gets tools, or forgets whom it greets
it("a welcome tried again twice still greets the same person, with no history and no tools", async () => {
  const deps = testDeps();
  const { owner, roomId, runId } = await beaWelcomed(deps);
  const secret = "The launch date is March 3rd";
  const message = await postMessage(deps, owner, { roomId, eventId: randomUUID(), text: secret });
  if (!message.ok) throw new Error(message.error.code);

  const second = await failAndRetry(deps, owner, roomId, await failAndRetry(deps, owner, roomId, runId));
  const context = await buildRunContext(deps, owner, { runId: second, contextTokens: 100_000 });
  if (!context.ok) throw new Error(context.error.code);

  expect(context.value.messages).toHaveLength(1);
  expect(context.value.messages[0]).toContain("Bea Lima");
  expect([context.value.systemPrompt, ...context.value.messages].join("\n")).not.toContain(secret);
});

// fails if: a mention of the lead while it welcomes someone is fed into the welcome instead of getting its own run
it("a mention of the lead while it is welcoming someone gets a run of its own", async () => {
  const deps = testDeps();
  const { owner, leadId, roomId, runId } = await beaWelcomed(deps);
  await changeRunState(deps, owner, { runId, status: "working" });
  const text = "@PM what should we build next?";
  const mention = { type: "agent" as const, id: leadId };

  const posted = await postMessageAndRequestRuns(deps, owner, {
    roomId,
    eventId: randomUUID(),
    text,
    mentions: [mention],
    mentionSpans: [{ ...mention, start: 0, end: 3 }],
  });

  expect(posted.ok).toBe(true);
  expect(deps.runLauncher.launched.at(-1)).toMatchObject({ requestedBy: owner.userId, agentId: leadId });
  expect(deps.runLauncher.launched.at(-1)?.runId).not.toBe(runId);
});

// fails if: a workspace whose plan is held gets a welcome run or a refusal line, decided apart from the reservation
it("with the plan held, nobody is welcomed and the Room shows no line of it", async () => {
  const deps = testDeps({
    billing: { enforcement: "on", runReserveMillicredits: RESERVE },
    payments: new FakePaymentProvider(),
  });
  // A workspace on a paid plan: the Trial has no payment to fail.
  const { auth: owner } = await ownerOfNewWorkspace(deps, ada);
  await heldPlanWithCredits(deps, owner);

  const { roomId } = await productTeam(deps, owner);

  expect(welcomed(deps)).toEqual([]);
  expect(await runStates(deps, owner, roomId)).toEqual([]);
  expect(welcomeLines(deps)).toEqual(["no_credits"]);
});

// fails if: a welcome lost after the entry committed is never given: the resent entry, or the template applied again
// once the credits came, still greets nobody
it("a welcome lost after the entry is given when the entry is resent, or the template applied again", async () => {
  const deps = testDeps({ billing: { enforcement: "on", runReserveMillicredits: RESERVE } });
  const owner = await ownerOf(deps, ada);
  await leaveCredits(deps, owner, 0);
  const { roomId } = await productTeam(deps, owner);
  const granted = await grantCredits(deps, owner, {
    kind: "top_up",
    amountMillicredits: 2 * RESERVE,
    expiresAt: null,
    source: "operator",
    actor: "operator:test",
    idempotencyKey: "welcome-credits",
  });
  if (!granted.ok) throw new Error(granted.error.code);
  const { auth: beaAuth } = await personIn(deps, owner.workspaceId, bea, "member");
  const entry = { roomId, eventId: randomUUID(), userId: beaAuth.userId };
  const lost = await addRoomMember(deps, owner, entry, entryAccess);
  if (!lost.ok) throw new Error(lost.error.code);

  await createTeamFromTemplate(deps, owner, { templateId: "product" });
  const resent = await addRoomMemberAndWelcome(deps, owner, entry, entryAccess);

  expect(resent.ok && resent.value.resent).toBe(true);
  expect(welcomed(deps)).toEqual([owner.userId, beaAuth.userId]);
});

/** The workspace's credits now: what is free and what Runs hold. */
async function credits(deps: TestDeps, owner: AuthContext) {
  const balance = await findCreditBalance(deps, owner);
  return { available: balance?.availableMillicredits, reserved: balance?.reservedMillicredits };
}

// fails if: a lead archived after the welcome read it, and before its transaction, still gets a run and a reservation
it("a lead archived just before the welcome's transaction gets no run, and reserves nothing", async () => {
  const deps = testDeps({ billing: { enforcement: "on", runReserveMillicredits: RESERVE } });
  const owner = await ownerOf(deps, ada);
  const { roomId, leadId } = await productTeam(deps, owner);
  const { auth: beaAuth } = await personIn(deps, owner.workspaceId, bea, "member");
  const added = await addRoomMember(
    deps,
    owner,
    { roomId, eventId: randomUUID(), userId: beaAuth.userId },
    entryAccess,
  );
  if (!added.ok) throw new Error(added.error.code);
  const archived = await archiveAgent(deps, owner, leadId);
  if (!archived.ok) throw new Error(archived.error.code);
  const before = await credits(deps, owner);

  // As the welcome does once it read the lead active: the decision under the lock is what is tested.
  const outcome = await queueWelcomeRun(deps, owner, {
    roomId,
    userId: beaAuth.userId,
    agentId: leadId,
    triggerSeq: added.value.event.seq,
    firstTask: null,
  });

  expect(outcome).toBe("no_lead");
  // Only the creator's, from before the archive.
  expect(welcomed(deps)).toEqual([owner.userId]);
  expect(await credits(deps, owner)).toEqual(before);
});

// fails if: a resend of an entry whose body names someone else greets that person with the first entry as trigger, or
// reserves credits with no run
it("a resent entry whose body names someone else greets only the person the entry was written for", async () => {
  const deps = testDeps({ billing: { enforcement: "on", runReserveMillicredits: RESERVE } });
  const owner = await ownerOf(deps, ada);
  const { roomId } = await productTeam(deps, owner);
  const { auth: beaAuth } = await personIn(deps, owner.workspaceId, bea, "member");
  const { auth: cidAuth } = await personIn(deps, owner.workspaceId, cid, "member");
  const { auth: linusAuth } = await personIn(deps, owner.workspaceId, linus, "member");
  await changeRoomWelcome(deps, owner, { roomId, welcomeNewMembers: false });
  await addMember(deps, owner, roomId, cidAuth.userId);
  await changeRoomWelcome(deps, owner, { roomId, welcomeNewMembers: true });
  const answered = { roomId, eventId: randomUUID(), userId: beaAuth.userId };
  await addRoomMemberAndWelcome(deps, owner, answered, entryAccess);
  const lost = { roomId, eventId: randomUUID(), userId: linusAuth.userId };
  const written = await addRoomMember(deps, owner, lost, entryAccess);
  if (!written.ok) throw new Error(written.error.code);
  const before = await credits(deps, owner);

  const resentAnswered = await addRoomMemberAndWelcome(
    deps,
    owner,
    { ...answered, userId: cidAuth.userId },
    entryAccess,
  );
  const afterAnswered = await credits(deps, owner);
  const resentLost = await addRoomMemberAndWelcome(deps, owner, { ...lost, userId: cidAuth.userId }, entryAccess);

  expect(resentAnswered.ok && resentAnswered.value.resent).toBe(true);
  expect(resentLost.ok && resentLost.value.resent).toBe(true);
  expect(afterAnswered).toEqual(before);
  expect(welcomed(deps)).toEqual([owner.userId, beaAuth.userId, linusAuth.userId]);
});
