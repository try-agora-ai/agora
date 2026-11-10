import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { FakeAgentRuntime } from "../../testing/fakes/agent-runtime.ts";
import { collectionInRoom } from "../../testing/library.ts";
import { roomWithAgent } from "../../testing/runs.ts";
import { createCollection } from "../library/index.ts";
import { listRoomEvents } from "../rooms/index.ts";
import { changeRunState } from "./change-run-state.ts";
import { generateRunReply } from "./generate-run-reply.ts";
import { postRunReply } from "./post-run-reply.ts";
import { queueRuns } from "./queue-runs.ts";
import { findRun } from "./runs.repo.ts";

// #307, G2 of the Room Output Gate: each chunk a search gives back is labelled with the Room's Collections that cover
// it, and a chunk none covers never reaches the model, whatever the index returned.

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };

const generate = (deps: TestDeps, agentRuntime: FakeAgentRuntime, auth: AuthContext, runId: string) =>
  generateRunReply({ ...deps, agentRuntime }, auth, {
    runId,
    contextTokens: 1000,
    runWait: { pollMs: 2_000, maxMs: 600_000 },
    searchTopK: { fallback: 8, byModel: {} },
    signal: new AbortController().signal,
    limits: { maxSteps: 64, maxActiveMs: 1_800_000, maxCostMicroUsd: 5_000_000 },
    spent: { steps: 0, activeMs: 0, costMicroUsd: 0 },
    onSpent: () => undefined,
    unknownUsageCalls: 0,
    onProgress: () => undefined,
  });

/** Ada's Room with Atlas, and a run queued for her request. */
async function queuedRun(deps: TestDeps) {
  const { owner, roomId, requestSeq, agentId } = await roomWithAgent(deps, ada, "@Atlas when do we ship?");
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  if (!run) throw new Error("no run was queued");
  return { owner, roomId, runId: run.runId };
}

const launchPlan = {
  name: "Launch",
  source: { name: "Acme Notion", kind: "notion" as const },
  documents: [{ documentId: "page-launch-plan", title: "Launch plan", text: "We ship on Friday." }],
};

// fails if: a chunk the index returns outside the Room's slices reaches the model (G2 missing)
it("a chunk the index returns outside the Room's Collections never reaches the model, which is told some results are unavailable", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, runId } = await queuedRun(deps);
  await collectionInRoom(deps, owner, roomId, launchPlan);
  const payroll = deps.libraryIndex.addDataSource(owner.workspaceId, { name: "HR Drive", kind: "google_drive" });
  deps.libraryIndex.addDocument(payroll, { documentId: "doc-payroll", title: "Payroll", text: "We ship zebracanary." });
  deps.libraryIndex.leakIntoSearches(payroll, "doc-payroll");
  let seen = "";
  const runtime = new FakeAgentRuntime().willCallTool("search_library", { query: "when do we ship" }, (output) => {
    seen = output;
    return "Friday.";
  });

  await generate(deps, runtime, owner, runId);

  expect(seen).toContain("We ship on Friday.");
  expect(seen).not.toContain("zebracanary");
  expect(seen).not.toContain("Payroll");
  expect(seen.endsWith("Some results are unavailable in this Room and were left out.")).toBe(true);
});

const pricing = {
  name: "Pricing",
  source: { name: "Acme Drive", kind: "google_drive" as const },
  documents: [{ documentId: "doc-pricing", title: "Pricing", text: "We ship the Pro plan at 30 dollars." }],
};

const refOf = (output: string, title: string) => new RegExp(`ref="([^"]+)" title="${title}"`).exec(output)?.[1];

// fails if: the post does not record on the run the Collections its reply came from, or the labels reach the Room's
// event with the citations
it("the Collections of the chunks the reply cites are recorded on the run with the post, and not in the Room", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, runId } = await queuedRun(deps);
  const launch = await collectionInRoom(deps, owner, roomId, launchPlan);
  await collectionInRoom(deps, owner, roomId, pricing);
  const runtime = new FakeAgentRuntime().willCallTool(
    "search_library",
    { query: "we ship" },
    (output) => `Friday :cite[${refOf(output, "Launch plan")}].`,
  );
  const working = await changeRunState(deps, owner, { runId, status: "working" });
  if (!working.ok) throw new Error(working.error.code);

  const reply = await generate(deps, runtime, owner, runId);
  if (!reply.ok || reply.value.kind !== "finished") throw new Error("the reply did not finish");
  const { text, sources } = reply.value;
  await postRunReply(deps, owner, { runId, text, ...(sources !== undefined && { sources }) });

  expect((await findRun(deps.db, owner, runId))?.originCollectionIds).toEqual([launch.collectionId]);
  const listed = await listRoomEvents(deps, owner, { roomId, limit: 50 });
  if (!listed.ok) throw new Error(listed.error.code);
  const posted = JSON.stringify(listed.value.events.filter((event) => event.type === "message.posted"));
  expect(posted).toContain("Launch plan");
  expect(posted).not.toContain("collectionIds");
  expect(posted).not.toContain(launch.collectionId);
});

/** A Collection of the workspace's HR Drive, with the answer, that the Room does not have. */
async function payrollCollection(deps: TestDeps, owner: AuthContext) {
  const dataSourceId = deps.libraryIndex.addDataSource(owner.workspaceId, { name: "HR Drive", kind: "google_drive" });
  deps.libraryIndex.addDocument(dataSourceId, {
    documentId: "doc-ship-date",
    title: "Ship date (HR)",
    text: "We ship on Monday, after the zebracanary review.",
  });
  const created = await createCollection(deps, owner, { name: "HR", items: [{ dataSourceId }] });
  if (!created.ok) throw new Error(created.error.code);
  return dataSourceId;
}

// fails if: a run asked by an Owner, who reaches every Collection, sees a chunk of a Collection its Room does not have
// (step 4 of the Demonstration of #3), whether the index keeps to the filter or not
it.each([
  { case: "the index keeps to the Room's slices", leak: false },
  { case: "the index returns the other Collection's chunk anyway", leak: true },
])(
  "a run asked by an Owner in a Room with only Collection A brings nothing of Collection B: $case",
  async ({ leak }) => {
    const deps = makeTestDeps();
    const { owner, roomId, runId } = await queuedRun(deps);
    const launch = await collectionInRoom(deps, owner, roomId, launchPlan);
    const hr = await payrollCollection(deps, owner);
    if (leak) deps.libraryIndex.leakIntoSearches(hr, "doc-ship-date");
    const outputs: string[] = [];
    const runtime = new FakeAgentRuntime().willCallTool("search_library", { query: "when do we ship" }, (output) => {
      outputs.push(output);
      return `Friday :cite[${refOf(output, "Launch plan")}].`;
    });

    const reply = await generate(deps, runtime, owner, runId);

    expect(outputs.join()).not.toContain("zebracanary");
    expect(outputs.join()).not.toContain("Ship date (HR)");
    expect(
      reply.ok &&
        reply.value.kind === "finished" &&
        reply.value.sources?.map((source) => (source.sourceKind === "room_memory" ? undefined : source.collectionIds)),
    ).toEqual([[launch.collectionId]]);
  },
);

// fails if: the chunk G2 left out, its title or the query reach the logs, or the log does not count what was left out
// (ADR-0014)
it("a search G2 cut is logged with how many results it left out, never the query nor the chunk", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, runId } = await queuedRun(deps);
  await collectionInRoom(deps, owner, roomId, launchPlan);
  const hr = await payrollCollection(deps, owner);
  deps.libraryIndex.leakIntoSearches(hr, "doc-ship-date");
  const runtime = new FakeAgentRuntime().willCallTool(
    "search_library",
    { query: "ship quokkacanary" },
    () => "Friday.",
  );

  await generate(deps, runtime, owner, runId);

  const logged = JSON.stringify(deps.logger.lines);
  expect(["zebracanary", "quokkacanary", "Ship date (HR)"].filter((word) => logged.includes(word))).toEqual([]);
  expect(deps.logger.lines.find((line) => line.msg === "run tool called")).toMatchObject({
    tool: "search_library",
    resultCount: 1,
    droppedCount: 1,
    outcome: "found",
  });
});
