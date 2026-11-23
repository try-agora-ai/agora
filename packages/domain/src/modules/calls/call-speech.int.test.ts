import { randomUUID } from "node:crypto";
import { toPublicId } from "@agora/contracts";
import { expect, it } from "vitest";
import { fakeCallMedia, recordingCallSessions } from "../../testing/calls.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { FakeProactivityClassifier } from "../../testing/fakes/proactivity-classifier.ts";
import { roomWithAgents } from "../../testing/runs.ts";
import { admitRoomMemory } from "../memory/index.ts";
import { postMessage } from "../rooms/index.ts";
import { postRunReply, startRunWorking } from "../runs/index.ts";
import { endBridgeSpeech, receiveBridgeUtterance, takeBridgeSpeech } from "./call-bridge.ts";
import { listCallAgents, setCallAgentPresence } from "./calls.repo.ts";
import { endCall } from "./end-call.ts";
import { speakCallReply } from "./speak-call-reply.ts";
import { startCall } from "./start-call.ts";
import { takeCallTurn } from "./take-call-turn.ts";

// #1217 (ADR-0117, ADR-0140): the agents speak in a call inside a Room. Each line a person says is told to the call's
// workflow; the gate lets at most one agent answer it (called by name wins, the others raise their hand); an agent's
// own reply never sets another agent off; and the winner's reply is handed to the voice bridge once, as it sounds.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@globex.test", name: "Bea" };

async function callWithTwoAgents(account = ada, classifier?: FakeProactivityClassifier) {
  const recorded = recordingCallSessions();
  let now = Date.parse("2026-11-23T12:00:00.000Z");
  const deps = makeTestDeps({
    clock: { now: () => new Date(now) },
    callMedia: fakeCallMedia(),
    calls: { sessions: recorded.sessions, ...(classifier && { classifier }) },
  });
  const { owner, roomId, agentIds } = await roomWithAgents(deps, account, ["Atlas", "Nova"]);
  const started = await startCall(deps, owner, { roomId, agentIds, eventId: randomUUID() });
  if (!started.ok) throw new Error(started.error.code);
  const callId = started.value.callId;
  // The voice bridge brought both in: the media server saw them enter.
  for (const one of await listCallAgents(deps.db, owner, callId)) {
    await setCallAgentPresence(deps.db, owner, one.id, "in_call");
  }
  const [atlas, nova] = agentIds;
  if (atlas === undefined || nova === undefined) throw new Error("no agents");
  let turns = 0;
  const say = async (text: string) => {
    turns += 1;
    const heard = await receiveBridgeUtterance(deps, {
      callId,
      speaker: toPublicId("user", owner.userId),
      key: `ada:${turns}`,
      text,
      durationMs: 1_200,
    });
    if (!heard.ok || heard.value === null) throw new Error("the line was not written");
    return heard.value.seq;
  };
  const turn = (seq: number) => takeCallTurn(deps, { workspaceId: owner.workspaceId, callId, seq, mayStart: true });
  const tick = () => takeCallTurn(deps, { workspaceId: owner.workspaceId, callId, seq: null, mayStart: true });
  const advance = (ms: number) => {
    now += ms;
  };
  return { deps, owner, roomId, callId, atlas, nova, say, turn, tick, advance, told: recorded.told };
}

/** The Room remembers `statement`, said there: an uncalled entry needs evidence (ADR-0117, `no_evidence`). */
async function rememberInRoom(scene: Awaited<ReturnType<typeof callWithTwoAgents>>, statement: string) {
  const { deps, owner, roomId } = scene;
  const posted = await postMessage(deps, owner, { roomId, eventId: randomUUID(), text: statement });
  if (!posted.ok) throw new Error(posted.error.code);
  const seq = posted.value.event.seq;
  const admitted = await admitRoomMemory(
    deps,
    { type: "room_memory", workspaceId: owner.workspaceId, roomId },
    {
      roomId,
      eventId: randomUUID(),
      kind: "decision",
      statement,
      validFrom: deps.clock.now(),
      processedFromSeq: seq,
      processedThroughSeq: seq,
      evidence: [{ seq, start: 0, end: statement.length, quote: statement }],
      extractor: { model: "extractor", version: "1", configuration: "extract-v1" },
      verifier: { model: "verifier", version: "1", configuration: "verify-v1" },
      verdict: "supported",
      validatedAt: deps.clock.now(),
    },
  );
  if (!admitted.ok) throw new Error(admitted.error.code);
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

// fails if: a question to "anyone" sets off both agents instead of the surest one, with the other raising its hand
it("lets one agent answer a question to anyone, and the other raises its hand", async () => {
  const classifier = new FakeProactivityClassifier()
    .willPropose({ reason: "unanswered_question", score: 0.96 })
    .willPropose({ reason: "unanswered_question", score: 0.98 });
  const scene = await callWithTwoAgents(ada, classifier);
  await rememberInRoom(scene, "The contract renews on 1 March");

  // ADR-0117: a question to nobody waits 10 s for a person to answer it; then the gate asks the classifier.
  expect(await scene.turn(await scene.say("Does anyone know when the contract renews?"))).toEqual({
    kind: "listen",
    questionPending: true,
  });
  scene.advance(11_000);
  const taken = await scene.tick();

  // The surer proposal (0.98, the second one asked) wins; the other agent raises its hand instead of talking over it.
  const surer = classifier.calls[1]?.agent.name === "Atlas" ? scene.atlas : scene.nova;
  const gates = await listCallAgents(scene.deps.db, scene.owner, scene.callId);
  const winner = gates.find((one) => one.agentId === surer);
  const other = gates.find((one) => one.agentId !== surer);
  expect(classifier.calls).toHaveLength(2);
  expect(taken).toEqual({ kind: "speak", callAgentId: winner?.id, runId: expect.any(String) });
  expect(other?.gate.handRaised).toBe(true);
  expect(winner?.gate.handRaised ?? false).toBe(false);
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
