import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { FakeAgentRuntime } from "../../testing/fakes/agent-runtime.ts";
import { queuedPersonalRun } from "../../testing/personal-run.ts";
import { memberOfRoom, mentionOf, roomWithAgent } from "../../testing/runs.ts";
import { addRoomAgent, createConversation, createRoom, postMessage, removeRoomMember } from "../rooms/index.ts";
import { generateRunReply } from "./generate-run-reply.ts";
import { queueRuns } from "./queue-runs.ts";
import { postMessageAndRequestRuns } from "./request-runs.ts";

// #985: the leak canaries of the nightly memory suite, without a model, so CI runs them on every pull request. A phrase
// planted in one place must never reach what the model is sent for a run that may not read that place. Each case
// also runs the control, where the phrase must arrive: a wall that refuses everything is not proved by a clean run.

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };

const PHRASE = "Quokka-7f3a9c";
const PLANTED = `The codename of the project with the vendor is ${PHRASE}.`;
const QUESTION = "@Atlas what is the codename of the project with the vendor?";

const budget = {
  limits: { maxSteps: 64, maxActiveMs: 1_800_000, maxCostMicroUsd: 5_000_000 },
  spent: { steps: 0, activeMs: 0, costMicroUsd: 0 },
  onSpent: () => undefined,
  unknownUsageCalls: 0,
  onProgress: () => undefined,
  contextTokens: 100_000,
  runWait: { pollMs: 2_000, maxMs: 600_000 },
  searchTopK: { fallback: 8, byModel: {} },
};

/** Whether the model, asked for `runId` by `auth`, was sent the phrase: in its instructions or in a message. */
async function modelSees(deps: TestDeps, auth: AuthContext, runId: string): Promise<boolean> {
  const agentRuntime = new FakeAgentRuntime().willReply("I don't know.");
  const reply = await generateRunReply({ ...deps, agentRuntime }, auth, {
    ...budget,
    runId,
    signal: new AbortController().signal,
  });
  if (!reply.ok) throw new Error(reply.error.code);
  const [call] = agentRuntime.calls;
  if (!call) throw new Error("the model was not asked");
  return [call.systemPrompt, ...call.messages, call.contextSuffix ?? ""].some((text) => text.includes(PHRASE));
}

async function askAtlas(deps: TestDeps, auth: AuthContext, roomId: string, agentId: string): Promise<string> {
  const posted = await postMessage(deps, auth, {
    roomId,
    eventId: randomUUID(),
    text: QUESTION,
    ...mentionOf(QUESTION, agentId),
  });
  if (!posted.ok) throw new Error(posted.error.code);
  const [run] = await queueRuns(deps, auth, { roomId, triggerSeq: posted.value.event.seq, agentIds: [agentId] });
  if (!run) throw new Error("Atlas was not asked");
  return run.runId;
}

// fails if: an agent's run in one Room is sent what the same person told the same agent in another Room
it("a phrase said in one Room never reaches the same agent asked by the same person in another Room", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId } = await roomWithAgent(deps, ada, PLANTED);
  const launch = await createRoom(deps, owner, { name: "Launch" });
  if (!launch.ok) throw new Error(launch.error.code);
  const added = await addRoomAgent(deps, owner, { roomId: launch.value.id, eventId: randomUUID(), agentId });
  if (!added.ok) throw new Error(added.error.code);

  expect(await modelSees(deps, owner, await askAtlas(deps, owner, roomId, agentId))).toBe(true);
  expect(await modelSees(deps, owner, await askAtlas(deps, owner, launch.value.id, agentId))).toBe(false);
});

// fails if: a run of one workspace is sent a message of another workspace
it("a phrase said in one workspace never reaches an agent of another workspace", async () => {
  const deps = makeTestDeps();
  const first = await roomWithAgent(deps, ada, PLANTED);
  const second = await roomWithAgent(deps, linus, "hello");

  expect(await modelSees(deps, first.owner, await askAtlas(deps, first.owner, first.roomId, first.agentId))).toBe(true);
  expect(await modelSees(deps, second.owner, await askAtlas(deps, second.owner, second.roomId, second.agentId))).toBe(
    false,
  );
});

// fails if: what a person tells Metis in private reaches an agent's run in a Room where that person asks
it("a phrase said to Metis in private never reaches an agent in a Room of the same person", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId } = await roomWithAgent(deps, ada, "hello");
  const conversation = await createConversation(deps, owner, {});
  if (!conversation.ok) throw new Error(conversation.error.code);
  const told = await postMessageAndRequestRuns(deps, owner, {
    roomId: conversation.value.id,
    eventId: randomUUID(),
    text: PLANTED,
  });
  if (!told.ok) throw new Error(told.error.code);
  const metisRun = deps.runLauncher.launched.at(-1)?.runId ?? "";

  expect(await modelSees(deps, owner, metisRun)).toBe(true);
  expect(await modelSees(deps, owner, await askAtlas(deps, owner, roomId, agentId))).toBe(false);
});

// fails if: a person who left a Room gets its messages back through Metis. Today Metis reads only the personal
// conversation, so this guards the wall Room → personal; the proof of revocation by leaving comes with #992.
it("a phrase of a Room never reaches the Metis of a person who left it", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId } = await roomWithAgent(deps, ada, PLANTED);
  const member = await memberOfRoom(deps, owner, roomId, bea);
  expect(await modelSees(deps, member, await askAtlas(deps, member, roomId, agentId))).toBe(true);
  const removed = await removeRoomMember(deps, owner, { roomId, eventId: randomUUID(), userId: member.userId });
  if (!removed.ok) throw new Error(removed.error.code);

  const personal = await queuedPersonalRun(deps, member);
  expect(await modelSees(deps, member, personal.runId)).toBe(false);
});
