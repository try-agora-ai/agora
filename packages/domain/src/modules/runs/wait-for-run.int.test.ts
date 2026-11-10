import { randomUUID } from "node:crypto";
import { toPublicId } from "@agora/contracts";
import { afterEach, expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { type FakeLinearMcpServer, startFakeLinearMcpServer } from "../../testing/fake-linear-mcp-server.ts";
import { FakeAgentRuntime } from "../../testing/fakes/agent-runtime.ts";
import { collectionInRoom } from "../../testing/library.ts";
import { roomWithAgents } from "../../testing/runs.ts";
import { giveAtlasTools, linearTool, toolServerFor } from "../../testing/tools.ts";
import { unlinkCollection } from "../library/index.ts";
import { addRoomAgent, createRoom, postMessage, readRoomLiveState } from "../rooms/index.ts";
import { beginGeneration } from "./begin-generation.ts";
import { changeRunState } from "./change-run-state.ts";
import { endCancelledRun } from "./end-cancelled-run.ts";
import { endRunWithoutReply } from "./end-run-without-reply.ts";
import { generateRunReply } from "./generate-run-reply.ts";
import { postRunReply } from "./post-run-reply.ts";
import { queueRuns } from "./queue-runs.ts";
import { requestApproval } from "./request-approval.ts";
import type { RunLimits } from "./run-budget.ts";

// #385 (P2, E7 of epic #4): `wait_for_run`, the tool by which a run waits for another run of its Room asked before it,
// reading the Postgres until that run ends or the wait's limit passes, and gets its reply, labelled with the Room.

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };

const LIMITS: RunLimits = { maxSteps: 64, maxActiveMs: 1_800_000, maxCostMicroUsd: 5_000_000 };
const CANARY = "canary-ocelot-7731";

const NOT_WAITABLE = "You can wait only for a run of this Room asked before yours: nothing was waited for.";

const generate = (
  deps: TestDeps,
  agentRuntime: FakeAgentRuntime,
  auth: AuthContext,
  runId: string,
  runWait = { pollMs: 20, maxMs: 60_000 },
) =>
  generateRunReply({ ...deps, agentRuntime }, auth, {
    runId,
    contextTokens: 10_000,
    searchTopK: { fallback: 8, byModel: {} },
    runWait,
    signal: new AbortController().signal,
    limits: LIMITS,
    spent: { steps: 0, activeMs: 0, costMicroUsd: 0 },
    onSpent: () => undefined,
    unknownUsageCalls: 0,
    onProgress: () => undefined,
  });

/** Ada's Room with the agents of `names`, all asked in one message in that order, the first two working. */
async function runsOf(deps: TestDeps, names = ["Analista", "Redator"]) {
  const scene = await roomWithAgents(deps, ada, names);
  const runs = await queueRuns(deps, scene.owner, {
    roomId: scene.roomId,
    triggerSeq: scene.requestSeq,
    agentIds: scene.agentIds,
  });
  const runIds = runs.map((run) => run.runId);
  for (const runId of runIds.slice(0, 2)) await changeRunState(deps, scene.owner, { runId, status: "working" });
  return { ...scene, runIds };
}

/** The steps the Room shows now, of every agent. */
const stepsShown = async (deps: TestDeps, roomId: string) =>
  (await readRoomLiveState(deps, roomId)).typing.flatMap((author) =>
    author.type === "agent" && author.step ? [author.step] : [],
  );

/** The Redator's model: it waits for `runId`, and its reply is what the tool gave back. */
const waitingFor = (runId: string) =>
  new FakeAgentRuntime().willCallTool("wait_for_run", { run: toPublicId("run", runId) }, (output) => output);

/** Resolves once the Room shows `agentId` waiting, the barrier that the wait began. */
async function untilWaiting(deps: TestDeps, roomId: string, agentId: string) {
  await expect
    .poll(async () =>
      (await readRoomLiveState(deps, roomId)).typing.flatMap((author) =>
        author.type === "agent" && author.step?.kind === "waiting_for_run" ? [author.step.agentId] : [],
      ),
    )
    .toEqual([agentId]);
}

const replyText = (generated: Awaited<ReturnType<typeof generate>>) => {
  if (!generated.ok || generated.value.kind !== "finished") throw new Error("the reply did not finish");
  return generated.value;
};

// fails if: the wait does not end with the reply the run waited for posted, labelled with the Room and the agent, the
// Room does not see the run waiting for that agent while it waits, the call is not a step, or the reply reaches a log
it("the run waits for a run asked before it and gets its reply, labelled with the Room, with nothing of it logged", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentIds, runIds } = await runsOf(deps);
  const [analista = "", redator = ""] = runIds;
  const [analistaId = ""] = agentIds;

  const generating = generate(deps, waitingFor(analista), owner, redator);
  await untilWaiting(deps, roomId, analistaId);
  const posted = await postRunReply(deps, owner, { runId: analista, text: `Revenue was 42 million (${CANARY}).` });
  if (!posted.ok) throw new Error(posted.error.code);
  const reply = replyText(await generating);

  expect(reply.text).toBe(
    `<run_reply source="room" run="${toPublicId("run", analista)}" agent="Analista">\nRevenue was 42 million (${CANARY}).\n</run_reply>`,
  );
  // Two calls to the model and the wait.
  expect(reply.spent.steps).toBe(3);
  expect(await stepsShown(deps, roomId)).toEqual([]);
  expect(JSON.stringify(deps.logger.lines)).not.toContain(CANARY);
  expect(deps.logger.lines.find((line) => line.msg === "run tool called")).toMatchObject({
    tool: "wait_for_run",
    outcome: "answered",
    waitedRunId: toPublicId("run", analista),
  });
});

// fails if: `wait_for_run` does not read the Room's permissions again (G0, ADR-0056), so a Room that lost a Collection
// during the generation still lets the run wait and go on with the reply it waited for
it("a Room whose permissions changed during the generation refuses the wait, as every tool of G0 does", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, runIds } = await runsOf(deps);
  const [analista = "", redator = ""] = runIds;
  const { collectionId } = await collectionInRoom(deps, owner, roomId, {
    name: "Launch",
    source: { name: "Acme Notion", kind: "notion" },
    documents: [{ documentId: "page-launch-plan", title: "Launch plan", text: "We ship on Friday." }],
  });
  const begun = await beginGeneration(deps, owner, { runId: redator });
  if (!begun.ok) throw new Error(begun.error.code);
  const unlink = async () => {
    const unlinked = await unlinkCollection(deps, owner, { roomId, eventId: randomUUID(), collectionId });
    if (!unlinked.ok) throw new Error(unlinked.error.code);
  };
  const runtime = new FakeAgentRuntime().willCallTools(
    [{ tool: "wait_for_run", args: { run: toPublicId("run", analista) }, before: unlink }],
    ([output]) => output ?? "",
  );

  // A short wait, so that a wait the gate let through ends and fails the expectations rather than the test's time.
  const reply = await generate(deps, runtime, owner, redator, { pollMs: 20, maxMs: 200 });

  expect(reply.ok && reply.value.kind).toBe("permissions_changed");
  expect(await stepsShown(deps, roomId)).toEqual([]);
  expect(deps.logger.lines.filter((line) => line.msg === "run tool called").map((line) => line.outcome)).toEqual([
    "permissions_changed",
  ]);
});

// fails if: a run may wait for a run asked after it (a cycle), of another Room or of another workspace, or for an id
// that is no run, instead of being told so, fixed, with no wait and no step
it.each([
  { case: "asked after it", target: "later" },
  { case: "of another Room of the workspace", target: "other_room" },
  { case: "of another workspace", target: "other_workspace" },
  { case: "that is not a run's id", target: "nonsense" },
] as const)("waiting for a run $case is refused with a fixed notice, without a wait nor a step", async ({ target }) => {
  const deps = makeTestDeps();
  const { owner, roomId, agentIds, runIds } = await runsOf(deps, ["Analista", "Redator", "Revisor"]);
  const [, redator = "", revisor = ""] = runIds;
  const [analistaId = ""] = agentIds;
  const room = await createRoom(deps, owner, { name: "Finance" });
  if (!room.ok) throw new Error(room.error.code);
  await addRoomAgent(deps, owner, { roomId: room.value.id, eventId: randomUUID(), agentId: analistaId });
  const asked = await postMessage(deps, owner, { roomId: room.value.id, eventId: randomUUID(), text: "the costs" });
  if (!asked.ok) throw new Error(asked.error.code);
  const [elsewhere] = await queueRuns(deps, owner, {
    roomId: room.value.id,
    triggerSeq: asked.value.event.seq,
    agentIds: [analistaId],
  });
  const globex = await roomWithAgents(deps, linus, ["Analista"]);
  const [outside] = await queueRuns(deps, globex.owner, {
    roomId: globex.roomId,
    triggerSeq: globex.requestSeq,
    agentIds: globex.agentIds,
  });
  const targets = {
    later: toPublicId("run", revisor),
    other_room: toPublicId("run", elsewhere?.runId ?? ""),
    other_workspace: toPublicId("run", outside?.runId ?? ""),
    nonsense: "the Analista's run",
  };
  const runtime = new FakeAgentRuntime().willCallTool("wait_for_run", { run: targets[target] }, (output) => output);

  const reply = replyText(await generate(deps, runtime, owner, redator));

  expect(reply.text).toBe(NOT_WAITABLE);
  expect(reply.spent.steps).toBe(2);
  expect(await stepsShown(deps, roomId)).toEqual([]);
});

// fails if: a run waited for that ends without a reply leaves the waiting run waiting, or does not tell it how it
// ended, so it goes on without it
it.each([
  { case: "fails", end: "failed", said: "it failed" },
  { case: "stops at a limit", end: "limit", said: "it stopped at a limit" },
  { case: "is stopped", end: "cancelled", said: "it was stopped" },
] as const)("a run waited for that $case ends the wait, and the run is told so", async ({ end, said }) => {
  const deps = makeTestDeps();
  const { owner, roomId, agentIds, runIds } = await runsOf(deps);
  const [analista = "", redator = ""] = runIds;

  const generating = generate(deps, waitingFor(analista), owner, redator);
  await untilWaiting(deps, roomId, agentIds[0] ?? "");
  const ended =
    end === "cancelled"
      ? await endCancelledRun(deps, owner, { runId: analista, text: "" })
      : await endRunWithoutReply(deps, owner, {
          runId: analista,
          outcome: end === "failed" ? "model_unavailable" : "step_limit",
        });
  if (!ended.ok) throw new Error(ended.error.code);
  const reply = replyText(await generating);

  expect(reply.text).toBe(`The run of Analista ended without a reply (${said}): go on without it.`);
});

// fails if: the wait outlasts its limit while the run waited for keeps working, or leaves the Room showing the wait
it("a run waited for that is still working when the wait's limit passes ends the wait, and the run is told so", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, runIds } = await runsOf(deps);
  const [analista = "", redator = ""] = runIds;

  const reply = replyText(await generate(deps, waitingFor(analista), owner, redator, { pollMs: 20, maxMs: 200 }));

  expect(reply.text).toBe("The run of Analista is still working, and the wait is over: go on without it.");
  expect(await stepsShown(deps, roomId)).toEqual([]);
  expect(deps.logger.lines.find((line) => line.msg === "run tool called")).toMatchObject({ outcome: "timeout" });
});

let linear: FakeLinearMcpServer | undefined;
afterEach(async () => {
  await linear?.close();
  linear = undefined;
});

// fails if: a run waited for that paused for the Room's approval of a write (#386) counts as ended, so the waiting run
// goes on at once without its reply, told it ended in a way no run ends, instead of waiting for it as for a working one
it("a run waited for that waits for an approval keeps the wait going until its limit, as a working one does", async () => {
  linear = await startFakeLinearMcpServer("lin_api_dedicated-account");
  const deps = makeTestDeps({ toolServer: toolServerFor(linear) });
  const { owner, agentIds, runIds } = await runsOf(deps);
  const [analista = "", redator = ""] = runIds;
  const toolId = await linearTool(deps, owner, linear, { token: "lin_api_dedicated-account" });
  await giveAtlasTools(deps, owner, agentIds[0] ?? "", [toolId]);
  const begun = await beginGeneration(deps, owner, { runId: analista });
  if (!begun.ok) throw new Error(begun.error.code);
  const requested = await requestApproval(deps, owner, {
    runId: analista,
    park: 1,
    permissionsVersion: begun.value.permissionsVersion,
    action: { toolId, toolName: "Linear", operation: "create_issue", args: { title: "Quarter summary" } },
    ttlMs: 60_000,
  });
  if (!requested.ok || requested.value.kind !== "requested") throw new Error("the approval was not requested");

  const reply = replyText(await generate(deps, waitingFor(analista), owner, redator, { pollMs: 20, maxMs: 200 }));

  expect(reply.text).toBe("The run of Analista is still working, and the wait is over: go on without it.");
  expect(deps.logger.lines.find((line) => line.msg === "run tool called")).toMatchObject({ outcome: "timeout" });
});

// fails if: a run is offered to wait, or may wait, for an earlier run of its own agent, which the Room's schedule only
// starts after that one ended (ADR-0066): the wait would only spend its time
it("a run keeps the stable wait tool but waiting for its own agent is refused", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentIds, runIds } = await runsOf(deps, ["Redator", "Analista"]);
  const [redatorFirst = "", analistaFirst = ""] = runIds;
  const askAnalista = async () => {
    const again = await postMessage(deps, owner, { roomId, eventId: randomUUID(), text: "and the costs?" });
    if (!again.ok) throw new Error(again.error.code);
    const [run] = await queueRuns(deps, owner, {
      roomId,
      triggerSeq: again.value.event.seq,
      agentIds: [agentIds[1] ?? ""],
    });
    return run?.runId ?? "";
  };
  const second = await askAnalista();
  const refused = new FakeAgentRuntime().willCallTool(
    "wait_for_run",
    { run: toPublicId("run", analistaFirst) },
    (output) => output,
  );
  const withRedator = replyText(await generate(deps, refused, owner, second, { pollMs: 20, maxMs: 200 }));
  // The Redator's run ends: only the Analista's own earlier run is open before the next one.
  const ended = await endRunWithoutReply(deps, owner, { runId: redatorFirst, outcome: "model_unavailable" });
  if (!ended.ok) throw new Error(ended.error.code);
  const alone = new FakeAgentRuntime().willReply("The costs.");
  await generate(deps, alone, owner, await askAnalista());

  expect(withRedator.text).toBe(NOT_WAITABLE);
  expect(alone.toolsOffered).toEqual([["wait_for_run"]]);
});

// fails if: a Room without another active run lacks the stable tool, spends no step, or starts waiting
it("offers the wait tool in a Room with no other active run and answers harmlessly in one step", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, runIds } = await runsOf(deps, ["Atlas"]);
  const runId = runIds[0] ?? "";
  const offered = new FakeAgentRuntime().willReply("Ok.");
  await generate(deps, offered, owner, runId);
  expect(offered.toolsOffered).toEqual([["wait_for_run"]]);
  const runtime = new FakeAgentRuntime().willCallTool("wait_for_run", { run: "" }, (output) => output);
  const reply = replyText(await generate(deps, runtime, owner, runId));
  expect(reply.text).toBe("There is no run to wait for.");
  expect(reply.spent.steps).toBe(3);
  expect(await stepsShown(deps, roomId)).toEqual([]);
  expect(runtime.calls[0]?.systemPrompt).toContain(
    "Only call wait_for_run when an earlier active run by another agent is on the activity board",
  );
});
