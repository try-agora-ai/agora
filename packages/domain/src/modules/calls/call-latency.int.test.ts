import { expect, it } from "vitest";
import type { Clock } from "../../platform/clock.ts";
import type { MeetingBot } from "../../ports/meeting-bot.ts";
import type { SpeechSynthesizer } from "../../ports/speech-synthesizer.ts";
import { callWithLines, fakeCallServices } from "../../testing/calls.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { roomWithAgent } from "../../testing/runs.ts";
import { listEvents } from "../rooms/index.ts";
import { changeRunState, postRunReply, queueRuns } from "../runs/index.ts";
import { listCallAgents } from "./calls.repo.ts";
import { speakCallReply } from "./speak-call-reply.ts";

// #1043 (voice latency): every hop from a person's line to the agent's voice is logged with the call's id and its
// times, so a slow call can be read hop by hop. Never the text of the line or of the reply.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const T0 = Date.parse("2026-01-01T10:00:00.000Z");

function movingClock(): Clock & { advance: (ms: number) => void } {
  let now = T0;
  return { now: () => new Date(now), advance: (ms) => (now += ms) };
}

/** Speech and a meeting bot whose work takes the time the test says, on the test's clock. */
function timedServices(clock: ReturnType<typeof movingClock>, ms: { synthesize: number; play: number }) {
  const base = fakeCallServices();
  const meetingBot: MeetingBot = {
    ...base.meetingBot,
    playAudio: async () => {
      clock.advance(ms.play);
    },
  };
  const speech: SpeechSynthesizer = {
    voice: "fake/voice",
    synthesize: async () => {
      clock.advance(ms.synthesize);
      return new Uint8Array([1, 2, 3]);
    },
  };
  return { ...base, meetingBot, speech };
}

// fails if: a hop of the reply is missing from the timing line, a delta is computed from the wrong hop, or the reply's
// text reaches the log
it("a spoken call reply logs each hop's time and the deltas between them, with no text", async () => {
  const clock = movingClock();
  const deps = makeTestDeps({ clock, calls: timedServices(clock, { synthesize: 3_000, play: 500 }) });
  const { owner, roomId, agentId } = await roomWithAgent(deps, ada);
  const { callId } = await callWithLines(deps, owner, {
    roomId,
    agentId,
    lines: ["Atlas, what is the deadline?"],
    end: false,
  });
  const events = await listEvents(deps.db, owner, { roomId, after: 0, limit: 100 });
  const lineSeq = events.find((event) => event.type === "call.utterance")?.seq;
  if (lineSeq === undefined) throw new Error("the line was not written");

  clock.advance(1_000);
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: lineSeq, agentIds: [agentId] });
  if (!run) throw new Error("no run was queued");
  clock.advance(500);
  await changeRunState(deps, owner, { runId: run.runId, status: "working" });
  clock.advance(4_000);
  const posted = await postRunReply(deps, owner, { runId: run.runId, text: "The deadline is Friday." });
  if (!posted.ok) throw new Error(posted.error.code);
  clock.advance(800);
  const [agent] = await listCallAgents(deps.db, owner, callId);
  if (!agent) throw new Error("no agent in the call");

  const spoken = await speakCallReply(deps, {
    workspaceId: owner.workspaceId,
    callId,
    callAgentId: agent.id,
    runId: run.runId,
  });

  expect(spoken.status).toBe("spoken");
  const timing = deps.logger.lines.find((line) => line.msg === "call reply timing");
  expect(timing).toMatchObject({
    lineAt: "2026-01-01T10:00:00.000Z",
    runQueuedAt: "2026-01-01T10:00:01.000Z",
    runStartedAt: "2026-01-01T10:00:01.500Z",
    replyPostedAt: "2026-01-01T10:00:05.500Z",
    replySeenAt: "2026-01-01T10:00:06.300Z",
    firstAudioAt: "2026-01-01T10:00:09.300Z",
    audioAcceptedAt: "2026-01-01T10:00:09.800Z",
    lineToQueuedMs: 1_000,
    queuedToStartedMs: 500,
    startedToPostedMs: 4_000,
    postedToSeenMs: 800,
    seenToFirstAudioMs: 3_000,
    firstAudioToAcceptedMs: 500,
    lineToAcceptedMs: 9_800,
  });
  expect(timing?.callId).toMatch(/^call_/);
  expect(timing?.runId).toMatch(/^run_/);
  expect(JSON.stringify(deps.logger.lines)).not.toContain("Friday");
  expect(JSON.stringify(deps.logger.lines)).not.toContain("deadline");
});

// fails if: the line's arrival is not logged with the caption's own times, or its text reaches the log
it("a line from the meeting bot logs when the caption started, how long it lasted and when it arrived", async () => {
  const clock = movingClock();
  const deps = makeTestDeps({ clock, calls: fakeCallServices() });
  const { owner, roomId, agentId } = await roomWithAgent(deps, ada);
  // The fake caption starts at index 0 of the epoch and lasts 1 s (callWithLines); its lag is measured to T0.
  await callWithLines(deps, owner, { roomId, agentId, lines: ["Atlas, what is the deadline?"], end: false });

  const received = deps.logger.lines.find((line) => line.msg === "call line received");
  expect(received).toMatchObject({
    captionStartedAt: "1970-01-01T00:00:00.000Z",
    captionDurationMs: 1_000,
    receivedAt: "2026-01-01T10:00:00.000Z",
    captionEndToReceivedMs: T0 - 1_000,
  });
  expect(received?.callId).toMatch(/^call_/);
  expect(typeof received?.seq).toBe("number");
  expect(JSON.stringify(deps.logger.lines)).not.toContain("deadline");
});
