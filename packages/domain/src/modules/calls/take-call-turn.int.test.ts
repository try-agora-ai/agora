import { expect, it } from "vitest";
import { callWithLines, fakeCallServices } from "../../testing/calls.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { roomWithAgent } from "../../testing/runs.ts";
import { listEvents } from "../rooms/index.ts";
import { findRunsOfRequests } from "../runs/index.ts";
import { receiveMeetingBotEvent } from "./receive-bot-event.ts";
import { takeCallTurn } from "./take-call-turn.ts";

// #1043 (voice latency, bugs a and b): within a batch of lines, the line that calls an agent by name may start its run
// even when it is not the newest; and a question Meet split into consecutive captions of one speaker reaches the run
// whole: its trigger is the last of those lines, and a speaker still talking is waited for.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bob = { subject: "google-bob", email: "bob@globex.test", name: "Bob" };

async function callOf(lines: string[]) {
  const deps = makeTestDeps({ calls: fakeCallServices() });
  const { owner, roomId, agentId } = await roomWithAgent(deps, ada);
  const { callId } = await callWithLines(deps, owner, { roomId, agentId, lines, end: false });
  const events = await listEvents(deps.db, owner, { roomId, after: 0, limit: 100 });
  const seqs = events.flatMap((event) => (event.type === "call.utterance" ? [event.seq] : []));
  const turn = (seq: number, flags: { mayStart: boolean; mayStartIfCalled?: boolean; mayHold?: boolean }) =>
    takeCallTurn(deps, { workspaceId: owner.workspaceId, callId, seq, ...flags });
  return { deps, owner, roomId, agentId, callId, seqs, turn };
}

// fails if: a line that called the agent by name is dropped because a newer line came in the same batch
it("an older line of the batch that calls the agent by name starts its run", async () => {
  const { seqs, turn } = await callOf(["Atlas, what is the deadline?", "Bea, can you share your screen"]);
  const [called] = seqs;
  if (called === undefined) throw new Error("no lines");

  const taken = await turn(called, { mayStart: false, mayStartIfCalled: true });

  expect(taken.kind).toBe("speak");
});

// fails if: an older line starts a run where the batch already started one (a second voice at once)
it("an older line does not start a run when the batch does not allow it", async () => {
  const { seqs, turn } = await callOf(["Atlas, what is the deadline?", "ok"]);
  const [called] = seqs;
  if (called === undefined) throw new Error("no lines");

  expect(await turn(called, { mayStart: false, mayStartIfCalled: false })).toEqual({
    kind: "listen",
    questionPending: false,
  });
});

// fails if: the run of a question Meet split in two captions reads only its first half
it("the run of a line continued by the same speaker is triggered by the last of those lines", async () => {
  const { deps, owner, roomId, agentId, seqs, turn } = await callOf([
    "Atlas, what is the deadline",
    "for the quarterly report?",
  ]);
  const [first, second] = seqs;
  if (first === undefined || second === undefined) throw new Error("no lines");

  const taken = await turn(first, { mayStart: true });

  expect(taken.kind).toBe("speak");
  const onFirst = await findRunsOfRequests(deps.db, owner, [{ roomId, triggerSeq: first, agentId }]);
  const onSecond = await findRunsOfRequests(deps.db, owner, [{ roomId, triggerSeq: second, agentId }]);
  expect(onFirst.size).toBe(0);
  expect([...onSecond.values()].map((run) => run.id)).toEqual([taken.kind === "speak" ? taken.runId : "none"]);
});

// fails if: the turn is decided while the line's speaker is still talking, cutting their question in half
it("a line whose speaker is still talking is held, with nothing decided, then taken", async () => {
  const { deps, seqs, turn } = await callOf(["Atlas, what is the deadline"]);
  const [line] = seqs;
  if (line === undefined) throw new Error("no lines");
  await receiveMeetingBotEvent(deps, {
    kind: "speech",
    botRef: "bot_1",
    speaking: true,
    participant: { name: "Ada", ref: "p1" },
  });

  expect(await turn(line, { mayStart: true, mayHold: true })).toEqual({ kind: "hold" });
  // Held once; taken again without the hold, it is decided as if it had not been held.
  expect((await turn(line, { mayStart: true, mayHold: false })).kind).toBe("speak");
});

// fails if: a call's turn reads or starts anything in another workspace
it("a turn told with another workspace finds no call and starts nothing", async () => {
  const { deps, callId, seqs } = await callOf(["Atlas, what is the deadline?"]);
  const other = await roomWithAgent(deps, bob);
  const [line] = seqs;
  if (line === undefined) throw new Error("no lines");

  const taken = await takeCallTurn(deps, { workspaceId: other.owner.workspaceId, callId, seq: line, mayStart: true });

  expect(taken).toEqual({ kind: "listen", questionPending: false });
  expect(deps.runLauncher.launched).toEqual([]);
});
