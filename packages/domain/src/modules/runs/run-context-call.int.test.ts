import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { callWithLines, fakeCallServices } from "../../testing/calls.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { FakeAgentRuntime } from "../../testing/fakes/agent-runtime.ts";
import { ATLAS, roomWithAgent } from "../../testing/runs.ts";
import { receiveMeetingBotEvent } from "../calls/index.ts";
import { maintainRoomMemory, publishRoomCheckpoint } from "../memory/index.ts";
import { findLastSeq, postMessage } from "../rooms/index.ts";
import { changeRunState } from "./change-run-state.ts";
import { postRunReply } from "./post-run-reply.ts";
import { queueRuns } from "./queue-runs.ts";
import { buildRunContext, type MeetingFacts } from "./run-context.ts";

// #1043: a run asked for by a line spoken in a Google Meet call answers as a colleague who just joined the meeting: it
// knows the meeting (title, when it started, who is in it), reads the meeting's lines and only a handful of earlier
// ones, and treats the rest of the Room and its memory as background it uses only when asked.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };

/** A clock the test moves forward by hand. */
function movableClock(iso: string) {
  let now = new Date(iso).getTime();
  return {
    now: () => new Date(now),
    advance(ms: number) {
      now += ms;
    },
  };
}

const MINUTE = 60_000;

/**
 * Ada's Room with Atlas: Ada's request at 09:00, seven older lines at 09:01 to 09:07, then, at 10:00, a call where Ada
 * asks Atlas whether it is there, Atlas answers in the call at 10:01, and Ada asks what it can help with at 10:02.
 */
async function meetingAfterOldWork() {
  const clock = movableClock("2026-01-05T09:00:00.000Z");
  const deps = makeTestDeps({ clock, calls: fakeCallServices() });
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, ada, "@Atlas list the demo tasks");
  for (let index = 1; index <= 7; index += 1) {
    clock.advance(MINUTE);
    const posted = await postMessage(deps, owner, { roomId, eventId: randomUUID(), text: `old demo task ${index}` });
    if (!posted.ok) throw new Error(posted.error.code);
  }
  clock.advance(53 * MINUTE);
  const { callId } = await callWithLines(deps, owner, {
    roomId,
    agentId,
    lines: ["Atlas, are you there?"],
    end: false,
  });
  const firstLine = await findLastSeq(deps.db, owner, roomId);
  const [first] = await queueRuns(deps, owner, { roomId, triggerSeq: firstLine, agentIds: [agentId] });
  await changeRunState(deps, owner, { runId: first?.runId ?? "", status: "working" });
  clock.advance(MINUTE);
  await postRunReply(deps, owner, { runId: first?.runId ?? "", text: "Yes, I'm here." });
  clock.advance(MINUTE);
  await receiveMeetingBotEvent(deps, {
    kind: "utterance",
    botRef: "bot_1",
    key: "bot_1:second",
    speaker: { name: "Ada", ref: "p1" },
    text: "What can you help me with?",
    startedAt: 1,
    durationMs: 1000,
  });
  const secondLine = await findLastSeq(deps.db, owner, roomId);
  const [second] = await queueRuns(deps, owner, { roomId, triggerSeq: secondLine, agentIds: [agentId] });
  return { deps, owner, roomId, agentId, callId, requestSeq, runId: second?.runId ?? "" };
}

const facts: MeetingFacts = {
  startedAt: new Date("2026-01-05T10:00:00.000Z"),
  present: ["Ada", "Bea"],
  title: "Weekly sync",
};

// fails if: a call's run reads the Room's older lines past a handful, loses the mark of where the meeting started, does
// not tell its own spoken replies apart, or misses the meeting's facts or the rule that earlier work is background
it("a call's run knows the meeting, reads its lines and five before them, and marks where it started and what was spoken", async () => {
  const { deps, owner, callId, runId } = await meetingAfterOldWork();
  const asked: string[] = [];

  const context = await buildRunContext(deps, owner, {
    runId,
    contextTokens: 100_000,
    call: {
      meetingFacts: async (id) => {
        asked.push(id);
        return facts;
      },
    },
  });

  if (!context.ok) throw new Error(context.error.code);
  expect(asked).toEqual([callId]);
  expect(context.value.messages).toEqual([
    "[Mon 2026-01-05 09:03] [Ada]: old demo task 3",
    "[Mon 2026-01-05 09:04] [Ada]: old demo task 4",
    "[Mon 2026-01-05 09:05] [Ada]: old demo task 5",
    "[Mon 2026-01-05 09:06] [Ada]: old demo task 6",
    "[Mon 2026-01-05 09:07] [Ada]: old demo task 7",
    "— Meeting started [Mon 2026-01-05 10:00] —",
    "[Mon 2026-01-05 10:00] [Ada · call]: Atlas, are you there?",
    "[Mon 2026-01-05 10:01] [Atlas · spoken in the call]: Yes, I'm here.",
    "[Mon 2026-01-05 10:02] [Ada · call]: What can you help me with?",
  ]);
  expect(context.value.contextCut).toBe(true);
  expect(context.value.spokenInCall).toBe(true);
  expect(context.value.prompt.fixed[0]).toContain(
    "You joined a live meeting as a participant; your reply is spoken aloud to everyone in it.",
  );
  expect(context.value.prompt.fixed[0]).toContain(
    "Everything earlier in this Room, and the Room memory, is background: use it only when someone in the meeting asks about it. Do not recount past work unless asked.",
  );
  expect(context.value.prompt.dynamic).toContain(
    [
      "The meeting you are in:",
      "- Title: Weekly sync.",
      "- Started at [Mon 2026-01-05 10:00].",
      "- In the meeting now: Ada, Bea.",
    ].join("\n"),
  );
  expect(context.value.prompt.dynamic).toContain(
    "Earlier messages of this Room, written before [Mon 2026-01-05 09:03], are background and not in this context. Use search_room_history and read_room_messages only when someone in the meeting asks about them.",
  );
});

// fails if: a meeting with no title or with nobody known reads as if it had them
it("a meeting without a title or a known attendee says so", async () => {
  const { deps, owner, runId } = await meetingAfterOldWork();

  const context = await buildRunContext(deps, owner, {
    runId,
    contextTokens: 100_000,
    call: { meetingFacts: async () => ({ ...facts, title: null, present: [] }) },
  });

  if (!context.ok) throw new Error(context.error.code);
  expect(context.value.prompt.dynamic).toContain(
    [
      "The meeting you are in:",
      "- Title: no title given.",
      "- Started at [Mon 2026-01-05 10:00].",
      "- In the meeting now: not known.",
    ].join("\n"),
  );
});

// fails if: the call's own model does not replace the agent's for a run of the call, or replaces it for a written one
it("a call's run uses the call's model; a written message in the same Room keeps the agent's", async () => {
  const { deps, owner, roomId, agentId, runId } = await meetingAfterOldWork();
  const written = await postMessage(deps, owner, { roomId, eventId: randomUUID(), text: "@Atlas in writing" });
  if (!written.ok) throw new Error(written.error.code);
  const [chat] = await queueRuns(deps, owner, { roomId, triggerSeq: written.value.event.seq, agentIds: [agentId] });
  const call = { model: "gpt-6-luna", meetingFacts: async () => facts };

  const spoken = await buildRunContext(deps, owner, { runId, contextTokens: 100_000, call });
  const typed = await buildRunContext(deps, owner, { runId: chat?.runId ?? "", contextTokens: 100_000, call });

  if (!spoken.ok || !typed.ok) throw new Error("a run was not found");
  expect(spoken.value.model).toBe("gpt-6-luna");
  expect(typed.value.model).toBe(ATLAS.model);
  expect(typed.value.spokenInCall).toBeUndefined();
  expect(typed.value.prompt.fixed[0]).not.toContain("live meeting");
  expect(typed.value.prompt.dynamic.join("\n")).not.toContain("The meeting you are in");
  expect(typed.value.messages).not.toContain("— Meeting started [Mon 2026-01-05 10:00] —");
});

// fails if: the Room's snapshot reaches a call's run without being labelled as background from before the meeting
it("the Room's snapshot reaches a call's run as background from before the meeting", async () => {
  const { deps, owner, roomId, requestSeq, runId } = await meetingAfterOldWork();
  const agentRuntime = new FakeAgentRuntime();
  const actor = { type: "room_memory" as const, workspaceId: owner.workspaceId, roomId };
  agentRuntime.willReply('{"candidates":[]}');
  await maintainRoomMemory({ ...deps, agentRuntime }, actor, { throughSeq: requestSeq });
  agentRuntime.willReply(JSON.stringify({ summary: "Goal: finish the demo tasks.", sourceSeqs: [requestSeq] }));
  expect((await publishRoomCheckpoint({ ...deps, agentRuntime }, actor, requestSeq)).ok).toBe(true);

  const context = await buildRunContext(deps, owner, {
    runId,
    contextTokens: 100_000,
    call: { meetingFacts: async () => facts },
  });

  if (!context.ok) throw new Error(context.error.code);
  const [memory] = context.value.prompt.memory;
  expect(
    memory?.startsWith(
      "Background from this Room before the meeting. Use it only when someone in the meeting asks about it.\n",
    ),
  ).toBe(true);
  expect(memory).toContain("Goal: finish the demo tasks.");
});
