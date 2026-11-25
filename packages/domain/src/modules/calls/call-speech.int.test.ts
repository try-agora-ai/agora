import { randomUUID } from "node:crypto";
import { toPublicId } from "@agora/contracts";
import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { fakeCallMedia, recordingCallSessions } from "../../testing/calls.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { FakeTurnJudge } from "../../testing/fakes/turn-judge.ts";
import { memberOfRoom, roomWithAgents } from "../../testing/runs.ts";
import { type BillingEnforcement, setWorkspacePlan, usageCostBySource } from "../billing/index.ts";
import { postMessage } from "../rooms/index.ts";
import { postRunReply, startRunWorking } from "../runs/index.ts";
import { endBridgeSpeech, receiveBridgeUtterance, takeBridgeSpeech } from "./call-bridge.ts";
import { callRoomName } from "./call-room.ts";
import { listCallAgents, setCallAgentPresence } from "./calls.repo.ts";
import { endCall } from "./end-call.ts";
import { speakCallReply } from "./speak-call-reply.ts";
import { startCall } from "./start-call.ts";
import { takeCallTurn } from "./take-call-turn.ts";

// #1217 (ADR-0117, ADR-0140), #1307: the agents speak in a call inside a Room. Each line a person says is told to the
// call's workflow; the turn lets at most one agent answer it, as in a natural conversation (called by name wins, the
// others stay silent); an agent's own reply never sets another agent off; and the winner's reply is handed to the voice
// bridge once, as it sounds. #1328: the turn is the chat's too (`decideTurn`), with one judge for both.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@globex.test", name: "Bea" };

async function callWithTwoAgents(account = ada, judge?: FakeTurnJudge, billing?: BillingEnforcement) {
  const recorded = recordingCallSessions();
  let now = Date.parse("2026-11-23T12:00:00.000Z");
  const media = fakeCallMedia();
  const deps = makeTestDeps({
    clock: { now: () => new Date(now) },
    callMedia: media,
    calls: { sessions: recorded.sessions, questionWaitMs: 2_000 },
    ...(judge && { turnJudge: judge }),
    ...(billing && { billing }),
  });
  const { owner, roomId, agentIds } = await roomWithAgents(deps, account, ["Atlas", "Nova"]);
  const started = await startCall(deps, owner, { roomId, agentIds, eventId: randomUUID() });
  if (!started.ok) throw new Error(started.error.code);
  const callId = started.value.callId;
  // The voice bridge brought both in: the media server saw them enter.
  for (const one of await listCallAgents(deps.db, owner, callId)) {
    await setCallAgentPresence(deps.db, owner, one.id, "in_call", deps.clock.now());
  }
  const [atlas, nova] = agentIds;
  if (atlas === undefined || nova === undefined) throw new Error("no agents");
  let turns = 0;
  const say = async (text: string, by = owner) => {
    turns += 1;
    const heard = await receiveBridgeUtterance(deps, {
      callId,
      speaker: toPublicId("user", by.userId),
      key: `ada:${turns}`,
      text,
      durationMs: 1_200,
    });
    if (!heard.ok || heard.value === null) throw new Error("the line was not written");
    return heard.value.seq;
  };
  // The workflow hands each turn who the API last told it was in the call, with the line.
  const peopleTold = (seq?: number) =>
    recorded.told.findLast((one) => one.kind === "line" && (seq === undefined || one.seq === seq))?.people;
  const turn = (seq: number, attempt?: string) => {
    const people = peopleTold(seq);
    return takeCallTurn(deps, {
      workspaceId: owner.workspaceId,
      callId,
      seq,
      mayStart: true,
      ...(people && { people }),
      ...(attempt && { attempt }),
    });
  };
  const tick = () => {
    const people = peopleTold();
    return takeCallTurn(deps, {
      workspaceId: owner.workspaceId,
      callId,
      seq: null,
      mayStart: true,
      ...(people && { people }),
    });
  };
  const advance = (ms: number) => {
    now += ms;
  };
  /** Who the media server has in the call's room: these people only. */
  const inCall = (...people: AuthContext[]) =>
    media.participants.set(
      callRoomName(callId),
      people.map((one) => toPublicId("user", one.userId)),
    );
  return { deps, owner, roomId, callId, atlas, nova, say, turn, tick, advance, inCall, told: recorded.told };
}

/** The run of `turn` replies `text`, as the run's workflow posts it. */
async function reply(
  scene: Awaited<ReturnType<typeof callWithTwoAgents>>,
  turn: Awaited<ReturnType<typeof takeCallTurn>>,
  text: string,
) {
  if (turn.kind !== "speak") throw new Error("no agent speaks");
  const working = await startRunWorking(scene.deps, scene.owner, { runId: turn.runId });
  if (!working.ok) throw new Error(working.error.code);
  const posted = await postRunReply(scene.deps, scene.owner, { runId: turn.runId, text });
  if (!posted.ok) throw new Error(posted.error.code);
  return turn;
}

// fails if: the call's workflow does not start with the call, or a person's line is not told to it (also when the
// bridge sends the same turn again, which is how a lost tell reaches the workflow)
it("starts the call's workflow, and tells it each line a person said, again when the turn is sent again", async () => {
  const { callId, say, deps, owner, told } = await callWithTwoAgents();

  const seq = await say("Good morning");
  const again = await receiveBridgeUtterance(deps, {
    callId,
    speaker: toPublicId("user", owner.userId),
    key: "ada:1",
    text: "Good morning",
    durationMs: 1_200,
  });

  expect(again).toEqual({ ok: true, value: { seq } });
  expect(told).toEqual([
    { kind: "watch", callId },
    { kind: "line", callId, seq },
    { kind: "line", callId, seq },
  ]);
});

// fails if: the call's workflow is not told who the media server has in the call with each line (#1307), or is told a
// name instead of an id
it("tells the call's workflow who is in the call with each line, by id", async () => {
  const scene = await callWithTwoAgents();
  scene.inCall(scene.owner);

  const seq = await scene.say("Good morning");

  expect(scene.told.at(-1)).toEqual({ kind: "line", callId: scene.callId, seq, people: [scene.owner.userId] });
});

// fails if: a line whose workflow could not be told is answered as written, so the bridge never sends it again
it("fails the turn when the call's workflow cannot be told, and tells it when the turn is sent again", async () => {
  const scene = await callWithTwoAgents();
  const tellLine = scene.deps.calls?.sessions?.tellLine;
  const sessions = scene.deps.calls?.sessions;
  if (sessions === undefined || tellLine === undefined) throw new Error("no sessions");
  sessions.tellLine = () => Promise.reject(new Error("Temporal is down"));
  const turn = {
    callId: scene.callId,
    speaker: toPublicId("user", scene.owner.userId),
    key: "ada:lost",
    text: "Atlas, are you there?",
    durationMs: 900,
  };

  await expect(receiveBridgeUtterance(scene.deps, turn)).rejects.toThrow("Temporal is down");
  sessions.tellLine = tellLine;
  const again = await receiveBridgeUtterance(scene.deps, turn);

  expect(again.ok && again.value !== null).toBe(true);
  expect(scene.told.filter((one) => one.kind === "line")).toHaveLength(1);
});

// fails if: an agent other than the one called by name answers, or both do (two voices at once)
it("lets only the agent called by name answer; the other one stays quiet", async () => {
  const scene = await callWithTwoAgents();

  const taken = await scene.turn(await scene.say("Nova, what did we decide about pricing?"));

  expect(taken).toMatchObject({ kind: "speak" });
  const gates = await listCallAgents(scene.deps.db, scene.owner, scene.callId);
  const nova = gates.find((one) => one.agentId === scene.nova);
  const atlas = gates.find((one) => one.agentId === scene.atlas);
  if (taken.kind !== "speak") throw new Error("no agent speaks");
  expect(taken.callAgentId).toBe(nova?.id);
  expect(atlas?.gate.handRaised ?? false).toBe(false);
});

/** Bea joins the Room and the call, and she and Ada greet each other in it: two people, and no agent answers. */
async function withBea(scene: Awaited<ReturnType<typeof callWithTwoAgents>>) {
  const person = await memberOfRoom(scene.deps, scene.owner, scene.roomId, bea);
  scene.inCall(scene.owner, person);
  expect(await scene.turn(await scene.say("Hi Bea"))).toMatchObject({ kind: "listen" });
  expect(await scene.turn(await scene.say("Hi Ada", person))).toMatchObject({ kind: "listen" });
  return person;
}

// fails if: alone with one person, a check that the agents hear goes unanswered (the call of 2026-11-23), or both agents
// answer it at once
it("answers one person's 'is anyone hearing me?' at once, with one agent only", async () => {
  const scene = await callWithTwoAgents();

  const taken = await scene.turn(await scene.say("is anyone hearing me?"));

  const gates = await listCallAgents(scene.deps.db, scene.owner, scene.callId);
  expect(taken).toEqual({ kind: "speak", callAgentId: expect.any(String), runId: expect.any(String) });
  expect(gates.filter((one) => one.gate.lastSpokeAt !== null).map((one) => one.id)).toEqual([
    taken.kind === "speak" ? taken.callAgentId : "",
  ]);
  expect(gates.map((one) => one.gate.handRaised)).toEqual([false, false]);
  const decided = scene.deps.logger.lines.filter((line) => line.msg === "turn decided");
  expect(decided.map(({ action, reason, via }) => `${action}:${reason}:${via}`).toSorted()).toEqual([
    "silent:floor_taken:rules",
    "speak:one_to_one:rules",
  ]);
  expect(JSON.stringify(decided)).not.toMatch(/hearing|Atlas|Nova|Ada/);
});

// fails if: with two people, a question to the group is answered before the people had their wait, or not after it;
// #1328: the judge says whether it is for the agents ("anyone up for lunch?" is not), and which one answers
it("with two people, answers a question to the group no person answered once the wait passed", async () => {
  const judge = new FakeTurnJudge().willJudge({ agents: ["Atlas"], reason: "to_the_group" });
  const scene = await callWithTwoAgents(ada, judge);
  await withBea(scene);

  expect(await scene.turn(await scene.say("Does anyone know when the contract renews?"))).toEqual({
    kind: "listen",
    questionPending: true,
    waitMs: 2_250,
  });
  scene.advance(2_000);
  const taken = await scene.tick();

  expect(taken).toMatchObject({ kind: "speak" });
  expect(judge.calls.map((call) => call.lines.at(-1)?.text)).toEqual(["Does anyone know when the contract renews?"]);
});

// fails if: the judge of a question no one answered reads a later message written in the Room as the line to judge
it("judges the question no one answered, not a message written after it", async () => {
  const judge = new FakeTurnJudge().willJudge({ agents: ["Nova"], reason: "to_the_group" });
  const scene = await callWithTwoAgents(ada, judge);
  await withBea(scene);

  await scene.turn(await scene.say("Did you send the invoice?"));
  const written = await postMessage(scene.deps, scene.owner, {
    roomId: scene.roomId,
    eventId: randomUUID(),
    text: "notes for later",
  });
  if (!written.ok) throw new Error(written.error.code);
  scene.advance(2_000);
  const taken = await scene.tick();

  expect(taken).toMatchObject({ kind: "speak" });
  expect(judge.calls.map((call) => call.lines.at(-1)?.text)).toEqual(["Did you send the invoice?"]);
});

// fails if: a question no one answered falls out of what the tick reads when many messages were written after it
it("still answers a question to the group after 20 messages were written in the Room", async () => {
  const scene = await callWithTwoAgents(
    ada,
    new FakeTurnJudge().willJudge({ agents: ["Atlas"], reason: "to_the_group" }),
  );
  await withBea(scene);

  await scene.turn(await scene.say("Does anyone know when the contract renews?"));
  for (let index = 0; index < 20; index += 1) {
    const written = await postMessage(scene.deps, scene.owner, {
      roomId: scene.roomId,
      eventId: randomUUID(),
      text: `note ${index}`,
    });
    if (!written.ok) throw new Error(written.error.code);
  }
  scene.advance(2_000);

  expect(await scene.tick()).toMatchObject({ kind: "speak" });
});

// fails if: a person who left the call still counts, so the one person left talks to agents that wait for a judge
it("counts only the people the media server has in the call", async () => {
  // Alone with two agents and talking with neither, the person gets an answer; the judge only says from which one.
  const judge = new FakeTurnJudge().willJudge({ agents: ["Nova"], reason: "to_an_agent" });
  const scene = await callWithTwoAgents(ada, judge);
  await withBea(scene);
  scene.inCall(scene.owner);

  expect(await scene.turn(await scene.say("Bea would know, I think"))).toMatchObject({ kind: "speak" });
  expect(judge.calls.map((call) => call.mustAnswer)).toEqual([true]);
});

// fails if: with two people, a line the rules leave open is not put to the judge, or its choice is not followed
it("with two people, lets the judge tell a line to the agents from one between people", async () => {
  const judge = new FakeTurnJudge()
    .willJudge({ agents: [], reason: "between_people" })
    .willJudge({ agents: ["Nova"], reason: "to_the_group" });
  const scene = await callWithTwoAgents(ada, judge);
  const person = await withBea(scene);

  expect(await scene.turn(await scene.say("I liked your deck", person))).toEqual({
    kind: "listen",
    questionPending: false,
  });
  const taken = await scene.turn(await scene.say("let's get the launch date pinned down"));

  const nova = (await listCallAgents(scene.deps.db, scene.owner, scene.callId)).find(
    (one) => one.agentId === scene.nova,
  );
  expect(taken).toEqual({ kind: "speak", callAgentId: nova?.id, runId: expect.any(String) });
  expect(judge.calls.map((call) => call.agents.map((agent) => agent.name).toSorted())).toEqual([
    ["Atlas", "Nova"],
    ["Atlas", "Nova"],
  ]);
  expect(judge.calls[1]?.lines.at(-1)).toEqual({ speaker: "Ada", text: "let's get the launch date pinned down" });
});

// fails if: a judge that fails lets an agent talk, or takes the call down with it
it("keeps every agent silent on a line whose judge failed", async () => {
  const scene = await callWithTwoAgents(ada, new FakeTurnJudge().willFail());
  const person = await withBea(scene);

  expect(await scene.turn(await scene.say("I liked your deck", person))).toEqual({
    kind: "listen",
    questionPending: false,
  });
  expect(scene.deps.logger.lines.filter((line) => line.reason === "judge_failed")).toHaveLength(2);
});

// fails if: an agent's reply sets another agent off, an agent answering an agent ("zero entrada indevida")
it("never lets an agent's reply set another agent off", async () => {
  const scene = await callWithTwoAgents();
  const asked = await scene.turn(await scene.say("Atlas, summarize the plan please"));
  await reply(scene, asked, "Nova will ship the pricing page on Friday.");

  // The reply is a line of the Room by Atlas, which names Nova: no agent answers it.
  const lastSeq = (await scene.say("ok")) - 1;
  expect(await scene.turn(lastSeq)).toEqual({ kind: "listen", questionPending: false });
});

// fails if: a reply is handed twice, handed with its markup, taken by two waits, or reaches another call
it("hands a reply to the voice bridge once, as it is spoken, and only to its own call", async () => {
  const scene = await callWithTwoAgents();
  const other = await callWithTwoAgents(bea);
  const asked = await reply(
    scene,
    await scene.turn(await scene.say("Nova, when is the launch?")),
    "**Friday**, see [the plan](https://x.test/p).",
  );
  const input = { workspaceId: scene.owner.workspaceId, callId: scene.callId, ...asked };

  expect(await speakCallReply(scene.deps, input)).toEqual({ status: "handed", maxMs: expect.any(Number) });
  expect(await speakCallReply(scene.deps, input)).toEqual({ status: "handed", maxMs: expect.any(Number) });
  expect(await takeBridgeSpeech(other.deps, other.callId, { waitMs: 0 })).toEqual({ ok: true, value: null });

  const taken = await takeBridgeSpeech(scene.deps, scene.callId, { waitMs: 0 });
  expect(taken.ok && taken.value).toMatchObject({
    runId: asked.runId,
    agentId: scene.nova,
    text: "Friday, see the plan.",
    times: { lineAt: expect.any(Date), runQueuedAt: expect.any(Date), handedAt: expect.any(Date) },
  });
  expect(await takeBridgeSpeech(scene.deps, scene.callId, { waitMs: 0 })).toEqual({ ok: true, value: null });
});

// fails if: a wait of the bridge misses a reply handed while it waits (it would only hear it on the next wait)
it("wakes a waiting bridge as soon as a reply is handed", async () => {
  const scene = await callWithTwoAgents();
  const asked = await reply(scene, await scene.turn(await scene.say("Atlas, status?")), "All green.");

  const waiting = takeBridgeSpeech(scene.deps, scene.callId, { waitMs: 10_000 });
  await speakCallReply(scene.deps, { workspaceId: scene.owner.workspaceId, callId: scene.callId, ...asked });

  const taken = await waiting;
  expect(taken.ok && taken.value?.runId).toBe(asked.runId);
});

// fails if: the end of a reply is not told to the call's workflow, or is told for a call that ended
it("tells the call's workflow the reply ended, and refuses it for a call that ended", async () => {
  const scene = await callWithTwoAgents();
  const runId = randomUUID();

  expect(await endBridgeSpeech(scene.deps, { callId: scene.callId, runId, outcome: "interrupted" })).toEqual({
    ok: true,
    value: undefined,
  });
  expect(scene.told.at(-1)).toEqual({ kind: "speech_ended", callId: scene.callId, runId });

  const ended = await endCall(scene.deps, scene.owner, { roomId: scene.roomId, callId: scene.callId });
  if (!ended.ok) throw new Error(ended.error.code);
  expect(await endBridgeSpeech(scene.deps, { callId: scene.callId, runId, outcome: "spoken" })).toEqual({
    ok: false,
    error: { code: "call_not_found" },
  });
  expect(await takeBridgeSpeech(scene.deps, scene.callId, { waitMs: 0 })).toEqual({
    ok: false,
    error: { code: "call_not_found" },
  });
});

// fails if: a reply handed late (a step retried after the next one was handed) takes the place of the newer one
it("keeps every reply handed before the bridge takes them, and gives them in the order they were handed", async () => {
  const scene = await callWithTwoAgents();
  const first = await reply(scene, await scene.turn(await scene.say("Atlas, status?")), "All green.");
  const second = await reply(scene, await scene.turn(await scene.say("Nova, and pricing?")), "Done Friday.");
  const hand = (turn: typeof first) =>
    speakCallReply(scene.deps, { workspaceId: scene.owner.workspaceId, callId: scene.callId, ...turn });

  await hand(first);
  scene.advance(1_000);
  await hand(second);

  const take = async () => {
    const taken = await takeBridgeSpeech(scene.deps, scene.callId, { waitMs: 0 });
    return taken.ok ? (taken.value?.runId ?? null) : "not found";
  };
  expect([await take(), await take(), await take()]).toEqual([first.runId, second.runId, null]);
});

// #1338: the judge's call is a usage event of the workspace, priced, once per call, never with what was said.
const CANARY = "canary-7f3e-quarterly";

// fails if: a judged line writes no usage event, the same step written again writes a second one, the event or a log
// line carries what was said, or another workspace sees it
it("records one usage event per call of the judge, once for the same step, without what was said", async () => {
  const judge = new FakeTurnJudge()
    .willJudge({ agents: [], reason: "between_people" })
    .willJudge({ agents: [], reason: "between_people" });
  const scene = await callWithTwoAgents(ada, judge);
  const person = await withBea(scene);
  const other = await callWithTwoAgents({ subject: "google-cy", email: "cy@initech.test", name: "Cy" });

  const seq = await scene.say(`we should move the ${CANARY} review`, person);
  await scene.turn(seq, "wf-1:act-7:1");
  await scene.turn(seq, "wf-1:act-7:1");

  expect(judge.calls).toHaveLength(2);
  expect(await usageCostBySource(scene.deps, scene.owner, { since: new Date(0) })).toEqual([
    { source: "turn_judge", events: 1, costMicroUsd: 110, millicredits: 33 },
  ]);
  expect(await usageCostBySource(other.deps, other.owner, { since: new Date(0) })).toEqual([]);
  expect(JSON.stringify(scene.deps.logger.lines)).not.toContain(CANARY);
});

// fails if: a workspace out of credits with the switch on still pays the judge, or an open line is answered
it("out of credits with the switch on, the judge pauses and an open line stays between the people", async () => {
  const judge = new FakeTurnJudge();
  const scene = await callWithTwoAgents(ada, judge, { enforcement: "on", runReserveMillicredits: 5_000 });
  await setWorkspacePlan(scene.deps, scene.owner, { plan: "enterprise", actor: "operator:test" });
  const person = await withBea(scene);

  const open = await scene.turn(await scene.say("let's get the launch date pinned down", person));

  expect(judge.calls).toHaveLength(0);
  expect(open).toEqual({ kind: "listen", questionPending: false });
  // Each turn that left a line open paused the judge, the one joining the call included.
  expect(scene.deps.logger.lines.some((line) => line.msg === "turn judge paused")).toBe(true);
});
