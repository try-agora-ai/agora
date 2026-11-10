import { randomUUID } from "node:crypto";
import { toPublicId } from "@agora/contracts";
import { expect, it } from "vitest";
import { uuidv7 } from "../../platform/ids.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { roomWithAgents } from "../../testing/runs.ts";
import { findAgentRecord } from "../agents/index.ts";
import { addRoomAgent, createRoom, postMessage } from "../rooms/index.ts";
import { changeRunState } from "./change-run-state.ts";
import { postRunReply } from "./post-run-reply.ts";
import { queueRuns } from "./queue-runs.ts";
import { buildRunContext } from "./run-context.ts";
import { CONTEXT_READING_INSTRUCTIONS, HISTORY_INSTRUCTIONS } from "./run-prompt.ts";
import { insertQueuedRun } from "./runs.repo.ts";

// #385: every generation is told what the other agents of the Room are doing: the activity board, the runs of the
// Room not finished, each with its agent, its state, who asked and when, and whether it was asked before this run. G1:
// a section of the Room, and nothing of its requests but where they are in the history.

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };

const LARGE_BUDGET = 100_000;

/** Ada's Room with the three agents of `names`, all asked in one message in that order. */
async function threeRuns(deps: TestDeps, names = ["Analista", "Redator", "Revisor"]) {
  const scene = await roomWithAgents(deps, ada, names);
  const runs = await queueRuns(deps, scene.owner, {
    roomId: scene.roomId,
    triggerSeq: scene.requestSeq,
    agentIds: scene.agentIds,
  });
  return { ...scene, runIds: runs.map((run) => run.runId) };
}

const promptOf = async (deps: TestDeps, owner: Parameters<typeof buildRunContext>[1], runId: string) => {
  const context = await buildRunContext(deps, owner, { runId, contextTokens: LARGE_BUDGET });
  if (!context.ok) throw new Error(context.error.code);
  return [context.value.systemPrompt, context.value.contextSuffix].join("\n\n");
};

// fails if: the board is missing, leaves out a run not finished, misses its agent, state, who asked or when, or does not
// say which runs were asked before this one, in the order they were asked for
it("a run's context has the Room's activity board, in the order the runs were asked for, after the instructions and the section", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentIds, runIds } = await threeRuns(deps);
  const [analista = "", redator = "", revisor = ""] = runIds;
  await changeRunState(deps, owner, { runId: analista, status: "working" });
  await changeRunState(deps, owner, { runId: redator, status: "working" });
  // A later message of Ada asks the Analista again: a run asked after the Redator's, in another message.
  const later = await postMessage(deps, owner, { roomId, eventId: randomUUID(), text: "@Analista and the costs?" });
  if (!later.ok) throw new Error(later.error.code);
  const [again] = await queueRuns(deps, owner, {
    roomId,
    triggerSeq: later.value.event.seq,
    agentIds: [agentIds[0] ?? ""],
  });

  const prompt = await promptOf(deps, owner, redator);

  expect(prompt.split("\n\n")).toEqual([
    expect.stringContaining("How you talk with people:"),
    "You are Redator.",
    HISTORY_INSTRUCTIONS,
    CONTEXT_READING_INSTRUCTIONS,
    expect.stringContaining("Context of this conversation:"),
    [
      "Activity board of this Room: the runs of agents not finished now, in the order they were asked for.",
      `- ${toPublicId("run", analista)}: Analista, working; asked by Ada in the same message as you, before you.`,
      `- ${toPublicId("run", redator)}: Redator, working; this is you.`,
      `- ${toPublicId("run", revisor)}: Revisor, queued; asked by Ada in the same message as you, after you.`,
      `- ${toPublicId("run", again?.runId ?? "")}: Analista, queued; asked by Ada at [Thu 2026-01-01 00:00], after you.`,
    ].join("\n"),
  ]);
});

// fails if: a run that finished stays on the board, or a run of another Room of the workspace or of another workspace
// shows on it
it("the board has only the runs of this Room not finished: none that ended, of another Room, or of another workspace", async () => {
  const deps = makeTestDeps();
  const { owner, agentIds, runIds } = await threeRuns(deps);
  const [analista = "", redator = "", revisor = ""] = runIds;
  const [analistaId = ""] = agentIds;
  await changeRunState(deps, owner, { runId: analista, status: "working" });
  const posted = await postRunReply(deps, owner, { runId: analista, text: "Revenue was 42 million." });
  if (!posted.ok) throw new Error(posted.error.code);
  // Another Room of Ada's workspace with a run of the Analista not finished, and another workspace with two.
  const room = await createRoom(deps, owner, { name: "Finance" });
  if (!room.ok) throw new Error(room.error.code);
  const added = await addRoomAgent(deps, owner, { roomId: room.value.id, eventId: randomUUID(), agentId: analistaId });
  if (!added.ok) throw new Error(added.error.code);
  const asked = await postMessage(deps, owner, { roomId: room.value.id, eventId: randomUUID(), text: "the costs" });
  if (!asked.ok) throw new Error(asked.error.code);
  const elsewhere = await queueRuns(deps, owner, {
    roomId: room.value.id,
    triggerSeq: asked.value.event.seq,
    agentIds: [analistaId],
  });
  const globex = await roomWithAgents(deps, linus, ["Analista", "Redator"]);
  const outside = await queueRuns(deps, globex.owner, {
    roomId: globex.roomId,
    triggerSeq: globex.requestSeq,
    agentIds: globex.agentIds,
  });

  const prompt = await promptOf(deps, owner, redator);

  expect(prompt.split("\n\n")[5]).toEqual(
    [
      "Activity board of this Room: the runs of agents not finished now, in the order they were asked for.",
      `- ${toPublicId("run", redator)}: Redator, queued; this is you.`,
      `- ${toPublicId("run", revisor)}: Revisor, queued; asked by Ada in the same message as you, after you.`,
    ].join("\n"),
  );
  expect(elsewhere).toHaveLength(1);
  expect(outside).toHaveLength(2);
});

// fails if: a run alone in its Room is given a board with only itself, tokens for nothing
it("a run with no other run open in its Room has no board", async () => {
  const deps = makeTestDeps();
  const { owner, runIds } = await threeRuns(deps, ["Analista"]);

  const prompt = await promptOf(deps, owner, runIds[0] ?? "");

  expect(prompt).not.toContain("Activity board");
  expect(prompt.split("\n\n").slice(1)).toEqual([
    "You are Analista.",
    HISTORY_INSTRUCTIONS,
    CONTEXT_READING_INSTRUCTIONS,
    expect.stringMatching(/^Context of this conversation:/),
  ]);
});

// fails if: a run written without its queued event (by hand, as the smoke of the images seeds one) fails the generation
// of every run of its Room instead of being left off the board, which cannot place it in the order of the requests
it("a run with no queued event in the log is left off the board, and its own context has none", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentIds, runIds } = await threeRuns(deps, ["Analista", "Redator"]);
  const [, redator = ""] = runIds;
  const later = await postMessage(deps, owner, { roomId, eventId: randomUUID(), text: "and the costs?" });
  if (!later.ok) throw new Error(later.error.code);
  const unlogged = uuidv7(new Date("2026-01-01T00:00:00.000Z"));
  const analista = await findAgentRecord(deps.db, owner, agentIds[0] ?? "");
  await deps.db.transaction((tx) =>
    insertQueuedRun(tx, owner, {
      id: unlogged,
      roomId,
      agentId: agentIds[0] ?? "",
      agentVersionId: analista?.current.id ?? "",
      triggerSeq: later.value.event.seq,
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
    }),
  );

  const prompt = await promptOf(deps, owner, redator);
  const own = await promptOf(deps, owner, unlogged);

  expect(prompt).not.toContain(unlogged);
  expect(prompt).toContain("Activity board of this Room");
  expect(own).not.toContain("Activity board of this Room");
});
