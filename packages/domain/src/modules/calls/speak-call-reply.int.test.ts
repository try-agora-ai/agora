import { expect, it } from "vitest";
import { callWithLines, fakeCallServices } from "../../testing/calls.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { roomWithAgent } from "../../testing/runs.ts";
import { listEvents } from "../rooms/index.ts";
import { changeRunState, postRunReply, queueRuns } from "../runs/index.ts";
import { listCallAgents } from "./calls.repo.ts";
import { giveUpCallRun } from "./give-up-call-run.ts";
import { speakCallReply } from "./speak-call-reply.ts";

// #1043 (voice latency): the call waits for its run's reply on the Room's channel, not by polling, and a run past the
// call's wait is stopped, so it does not hold its agent's place in the Room's schedule for the next turn.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const NOW = Date.parse("2026-01-01T00:00:00.000Z");

/** A call of Ada's Room with Atlas in it, and Atlas's run working on her line. */
async function callWithWorkingRun() {
  let played = 0;
  const base = fakeCallServices();
  const deps = makeTestDeps({
    calls: {
      ...base,
      meetingBot: {
        ...base.meetingBot,
        playAudio: async () => {
          played += 1;
        },
      },
      speech: { voice: "fake/voice", synthesize: async () => new Uint8Array([1]) },
    },
  });
  const { owner, roomId, agentId } = await roomWithAgent(deps, ada);
  const { callId } = await callWithLines(deps, owner, { roomId, agentId, lines: ["Atlas, the deadline?"], end: false });
  const events = await listEvents(deps.db, owner, { roomId, after: 0, limit: 100 });
  const lineSeq = events.find((event) => event.type === "call.utterance")?.seq;
  if (lineSeq === undefined) throw new Error("the line was not written");
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: lineSeq, agentIds: [agentId] });
  if (!run) throw new Error("no run was queued");
  await changeRunState(deps, owner, { runId: run.runId, status: "working" });
  const [agent] = await listCallAgents(deps.db, owner, callId);
  if (!agent) throw new Error("no agent in the call");
  const input = { workspaceId: owner.workspaceId, callId, callAgentId: agent.id, runId: run.runId };
  return { deps, owner, input, played: () => played };
}

// fails if: the call reads the reply only on a timer (here a minute away), instead of when the Room announces it
it("a reply posted while the call waits for it is spoken when it is posted, not on the next poll", async () => {
  const { deps, owner, input, played } = await callWithWorkingRun();

  const speaking = speakCallReply(deps, { ...input, replyBy: NOW + 90_000 }, { recheckMs: 60_000 });
  // The wait has begun (subscribed) before the post: nothing has been spoken yet.
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(played()).toBe(0);
  const posted = await postRunReply(deps, owner, { runId: input.runId, text: "Friday." });
  expect(posted.ok).toBe(true);

  const spoken = await Promise.race([
    speaking,
    new Promise((resolve) => setTimeout(() => resolve("still waiting"), 3_000)),
  ]);
  expect(spoken).toEqual({ status: "spoken", durationMs: 1_000 });
  expect(played()).toBe(1);
});

// fails if: a call that stopped waiting leaves the run working, holding its agent's place in the schedule
it("a run the call gave up on is stopped, and its stop is told to its workflow", async () => {
  const { deps, input } = await callWithWorkingRun();
  const launcher = deps.runLauncher;

  const waited = await speakCallReply(deps, { ...input, replyBy: NOW - 1 }, {});
  expect(waited).toEqual({ status: "working" });
  const given = await giveUpCallRun(deps, input);

  expect(given).toEqual({ status: "stopped" });
  expect(launcher.stops).toEqual([input.runId]);
  // Again (a retried step): nothing more.
  expect(await giveUpCallRun(deps, input)).toEqual({ status: "stopped" });
  expect(launcher.stops.length).toBeLessThanOrEqual(2);
});

// fails if: a call of one workspace stops a run of another
it("a call cannot give up a run of another workspace", async () => {
  const { deps, input } = await callWithWorkingRun();
  const other = await roomWithAgent(deps, { subject: "google-bob", email: "bob@globex.test", name: "Bob" });
  const launcher = deps.runLauncher;

  expect(await giveUpCallRun(deps, { ...input, workspaceId: other.owner.workspaceId })).toEqual({ status: "skipped" });
  expect(launcher.stops).toEqual([]);
});
