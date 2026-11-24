import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { FakeAgentRuntime } from "../../testing/fakes/agent-runtime.ts";
import {
  collectionInRoom,
  connectedCollectionInRoom,
  roomAgentsForget,
  roomAgentsKnow,
} from "../../testing/library.ts";
import { ownerOfNewWorkspace } from "../../testing/people.ts";
import { memberOfRoom, mentionOf, roomWithAgent } from "../../testing/runs.ts";
import { setWorkspacePlan } from "../billing/index.ts";
import { createCollection, grantAccess, revokeAccess } from "../library/index.ts";
import { listRoomEvents, postMessage, readRoomLiveState } from "../rooms/index.ts";
import { takeStorageSnapshots } from "../storage/index.ts";
import { changeRunState } from "./change-run-state.ts";
import { generateRunReply } from "./generate-run-reply.ts";
import { postRunReply } from "./post-run-reply.ts";
import { queueRuns } from "./queue-runs.ts";
import type { RunLimits } from "./run-budget.ts";
import { CONTEXT_READING_INSTRUCTIONS, HISTORY_INSTRUCTIONS } from "./run-prompt.ts";
import type { SearchTopK } from "./tool-gateway.ts";
import { WAIT_INSTRUCTIONS } from "./wait-for-run.ts";

// #250: the run's tools, as the Tool Gateway builds them: `search_library` only in a Room with a Collection, each
// chunk under a ref of the run, and each call to a tool a step of the run's limits (ADR-0036).

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };

const LIMITS: RunLimits = { maxSteps: 64, maxActiveMs: 1_800_000, maxCostMicroUsd: 5_000_000 };

const TOP_K: SearchTopK = { fallback: 8, byModel: {} };

const generate = (
  deps: TestDeps,
  agentRuntime: FakeAgentRuntime,
  auth: AuthContext,
  runId: string,
  limits = LIMITS,
  searchTopK = TOP_K,
) =>
  generateRunReply({ ...deps, agentRuntime }, auth, {
    runId,
    contextTokens: 1000,
    runWait: { pollMs: 2_000, maxMs: 600_000 },
    searchTopK,
    signal: new AbortController().signal,
    limits,
    spent: { steps: 0, activeMs: 0, costMicroUsd: 0 },
    onSpent: () => undefined,
    unknownUsageCalls: 0,
    onProgress: () => undefined,
  });

/** Ada's Room with Atlas, on `model`, and a run queued for her request. */
async function queuedRun(deps: TestDeps, model?: string) {
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(
    deps,
    ada,
    "@Atlas when do we ship?",
    model === undefined ? {} : { model },
  );
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  if (!run) throw new Error("no run was queued");
  return { owner, roomId, agentId, runId: run.runId };
}

const launchPlan = {
  name: "Launch",
  source: { name: "Acme Notion", kind: "notion" as const },
  documents: [
    {
      documentId: "page-launch-plan",
      title: "Launch plan",
      text: "We ship on Friday.",
      sourceUrl: "https://www.notion.so/acme/launch-plan",
    },
  ],
};

const refsIn = (output: string) => [...output.matchAll(/ref="([^"]+)"/g)].map((match) => match[1]);

// fails if: a Room without a Collection offers the agent a search, or tells it how to cite
it("a run in a Room without a Collection offers only the wait tool and says nothing of citations", async () => {
  const deps = makeTestDeps();
  const { owner, runId } = await queuedRun(deps);
  const runtime = new FakeAgentRuntime().willReply("Friday.");

  await generate(deps, runtime, owner, runId);

  expect(runtime.toolsOffered).toEqual([["wait_for_run"]]);
  const [prompt] = runtime.calls.map((call) => call.systemPrompt);
  // #1028: history instructions are always fixed; per-run context follows the conversation in D.
  expect(
    prompt?.includes(
      `\n\nAnswer in one sentence.\n\n${HISTORY_INSTRUCTIONS}\n\n${CONTEXT_READING_INSTRUCTIONS}\n\n${WAIT_INSTRUCTIONS}\n\nFor social closure only (thanks, greetings, congratulations or goodbye), you may replace your entire reply with exactly one of 👍 🙏 🎉 👋. It becomes a reaction to the message that requested this run, not a message. Do not use this for a task, a substantive question, or anything needing an answer. Never use a reaction after your own question or while an approval is pending. Otherwise answer normally. Reactions never call another agent.`,
    ),
  ).toBe(true);
  expect(runtime.calls[0]?.contextSuffix).toMatch(/^Context of this conversation:/);
  expect(["search_library", ":cite", "Collection"].filter((word) => prompt?.includes(word))).toEqual([]);
});

// fails if: a run that can search is not told to search before stating something of the sources, nor to say so
// when the search did not find it, and makes it up instead (#315)
it("a run in a Room with a Collection is told to search before stating anything of the documents, and to say when it found nothing", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, runId } = await queuedRun(deps);
  await collectionInRoom(deps, owner, roomId, launchPlan);
  const runtime = new FakeAgentRuntime().willReply("I did not find it in the Room's Collections.");

  await generate(deps, runtime, owner, runId);

  expect(runtime.calls[0]?.systemPrompt).toContain(
    "Before you state anything that should come from the Room's documents, search them with search_library. When " +
      "the search does not bring the answer, say that you did not find it in the Room's Collections, and do not " +
      "make it up.",
  );
});

// fails if: a Room with a Collection does not offer search_library, the instructions do not say how to cite, or the
// chunk the reply marks does not come back with the reply, under its ref and labelled with its Collection (#307) and
// with the nodes its document descends from (#308)
it("a run in a Room with a Collection offers search_library, and the chunk the reply marks comes back with it", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, runId } = await queuedRun(deps);
  const { dataSourceId, collectionId } = await collectionInRoom(deps, owner, roomId, launchPlan);
  let ref = "";
  const runtime = new FakeAgentRuntime().willCallTool("search_library", { query: "when do we ship" }, (output) => {
    ref = refsIn(output)[0] ?? "";
    return `Friday :cite[${ref}].`;
  });

  const reply = await generate(deps, runtime, owner, runId);

  expect(runtime.toolsOffered).toEqual([["search_library", "wait_for_run"]]);
  expect(runtime.calls[0]?.systemPrompt).toContain(":cite[ref]");
  expect(ref).toMatch(/^[a-z0-9]{3}$/);
  expect(reply.ok && reply.value.kind === "finished" && reply.value.sources).toEqual([
    {
      ref,
      sourceKind: "notion",
      title: "Launch plan",
      sourceUrl: "https://www.notion.so/acme/launch-plan",
      fileId: null,
      snippet: "We ship on Friday.",
      documentId: "page-launch-plan",
      dataSourceId,
      collectionIds: [collectionId],
      parents: ["page-launch-plan"],
    },
  ]);
});

// fails if: a Collection unlinked while the run works still feeds the run's next search
it("a Collection unlinked during the run is gone from the next call of the tool", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, runId } = await queuedRun(deps);
  const { collectionId } = await collectionInRoom(deps, owner, roomId, launchPlan);
  const runtime = new FakeAgentRuntime().willCallTools(
    [
      { tool: "search_library", args: { query: "when do we ship" } },
      {
        tool: "search_library",
        args: { query: "when do we ship" },
        before: async () => {
          await roomAgentsForget(deps, owner, roomId, collectionId);
        },
      },
    ],
    (outputs) => outputs.map((output) => refsIn(output).length).join(","),
  );

  const reply = await generate(deps, runtime, owner, runId);

  expect(reply.ok && reply.value.kind === "finished" && reply.value.text).toBe("1,0");
  expect(deps.libraryIndex.searches).toHaveLength(1);
});

// fails if: a call to a tool is not a step of the run, so a run of tools never meets its step limit
it("each call to a tool counts as a step of the run's limits", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, runId } = await queuedRun(deps);
  await collectionInRoom(deps, owner, roomId, launchPlan);
  // The call asking for the search is one step and the search another: the reply's own call would be a third.
  const runtime = new FakeAgentRuntime().willCallTool("search_library", { query: "ship" }, () => "Friday.");

  const reply = await generate(deps, runtime, owner, runId, { ...LIMITS, maxSteps: 2 });

  expect(reply.ok && reply.value.kind).toBe("limit_reached");
  expect(reply.ok && reply.value.spent.steps).toBe(2);
});

// fails if: the tool checks the limit before the call to the model that asked for it is counted, so a run of one step
// searches anyway and spends two (ADR-0036; 1st review of #282)
it("a run whose step limit the call asking for a search reaches does not search", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, runId } = await queuedRun(deps);
  await collectionInRoom(deps, owner, roomId, launchPlan);
  const runtime = new FakeAgentRuntime().willCallTool("search_library", { query: "ship" }, () => "Friday.");

  const reply = await generate(deps, runtime, owner, runId, { ...LIMITS, maxSteps: 1 });

  expect(deps.libraryIndex.searches).toHaveLength(0);
  expect(reply.ok && reply.value.kind).toBe("limit_reached");
  expect(reply.ok && reply.value.spent.steps).toBe(1);
});

// fails if: a reply that marks only refs the run never received reaches the worker without the count of the refs
// dropped, so the metric never sees the model citing badly (1st review of #282)
it("a reply that marks only a ref the run never received is counted as one ref dropped", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, runId } = await queuedRun(deps);
  await collectionInRoom(deps, owner, roomId, launchPlan);
  const runtime = new FakeAgentRuntime().willCallTool(
    "search_library",
    { query: "ship" },
    () => "Friday :cite[unknown].",
  );
  const working = await changeRunState(deps, owner, { runId, status: "working" });
  if (!working.ok) throw new Error(working.error.code);

  const reply = await generate(deps, runtime, owner, runId);
  if (!reply.ok || reply.value.kind !== "finished") throw new Error("the reply did not finish");
  const { text, sources } = reply.value;
  const posted = await postRunReply(deps, owner, { runId, text, ...(sources !== undefined && { sources }) });

  expect(posted).toEqual({
    ok: true,
    value: { outcome: "posted", resent: false, citations: { cited: 0, dropped: 1 } },
  });
});

// fails if: the query, a chunk or a title reaches the logs (ADR-0014)
it("the search is logged with the tool, its duration and its results, never the query nor the chunks", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, runId } = await queuedRun(deps);
  await collectionInRoom(deps, owner, roomId, {
    name: "Launch",
    source: { name: "Acme Notion", kind: "notion" },
    documents: [{ documentId: "page-canary", title: "Canary title", text: "We ship the zebracanary on Friday." }],
  });
  const runtime = new FakeAgentRuntime().willCallTool("search_library", { query: "zebracanary" }, () => "Friday.");

  await generate(deps, runtime, owner, runId);

  const logged = JSON.stringify(deps.logger.lines);
  expect(logged).not.toContain("zebracanary");
  expect(logged).not.toContain("Canary title");
  expect(deps.logger.lines.find((line) => line.msg === "run tool called")).toMatchObject({
    runId: `run_${runId}`,
    tool: "search_library",
    resultCount: 1,
    outcome: "found",
  });
});

// fails if: the Room's readers are not told the agent searches the Library while the tool runs, it stays after, or
// the query reaches the live state or the Room's log (#320)
it("while search_library runs, the agent's line says it searches the Library, without the query", async () => {
  const deps = makeTestDeps({ clock: { now: () => new Date("2026-01-01T00:00:05.000Z") } });
  const { owner, roomId, agentId, runId } = await queuedRun(deps);
  await collectionInRoom(deps, owner, roomId, launchPlan);
  const working = await changeRunState(deps, owner, { runId, status: "working" });
  if (!working.ok) throw new Error(working.error.code);
  const logBefore = await listRoomEvents(deps, owner, { roomId, limit: 50 });
  const index = deps.libraryIndex;
  const search = index.search.bind(index);
  let during: unknown;
  index.search = async (...args) => {
    during = (await readRoomLiveState(deps, roomId)).typing;
    return search(...args);
  };
  const runtime = new FakeAgentRuntime().willCallTool("search_library", { query: "zebracanary" }, () => "Friday.");

  await generate(deps, runtime, owner, runId);

  expect(during).toEqual([
    {
      type: "agent",
      id: agentId,
      step: { kind: "searching_library", startedAtMs: 1767225605000 },
    },
  ]);
  expect(JSON.stringify(during)).not.toContain("zebracanary");
  expect((await readRoomLiveState(deps, roomId)).typing).toEqual([{ type: "agent", id: agentId }]);
  expect(await listRoomEvents(deps, owner, { roomId, limit: 50 })).toEqual(logBefore);
});

// fails if: a period the tool cannot read opens the searching step though no search is made, and the agent's line
// keeps saying it searches the Library after the call returned (#320 with #319)
it("a search with a period the tool cannot read leaves the agent's line without the searching step", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId, runId } = await queuedRun(deps);
  await collectionInRoom(deps, owner, roomId, launchPlan);
  const working = await changeRunState(deps, owner, { runId, status: "working" });
  if (!working.ok) throw new Error(working.error.code);
  const runtime = new FakeAgentRuntime().willCallTool("search_library", { query: "ship", period: "soon" }, () => "?");

  await generate(deps, runtime, owner, runId);

  expect(deps.libraryIndex.searches).toHaveLength(0);
  expect((await readRoomLiveState(deps, roomId)).typing).toEqual([{ type: "agent", id: agentId }]);
});

// fails if: an address that is not a web one, which the web would open on a click, reaches the citation
it("a chunk whose source gives an address that is not http or https is cited without it", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, runId } = await queuedRun(deps);
  await collectionInRoom(deps, owner, roomId, {
    name: "Launch",
    source: { name: "Acme Notion", kind: "notion" },
    documents: [
      { documentId: "page-a", title: "Launch plan", text: "We ship on Friday.", sourceUrl: "javascript:alert(1)" },
    ],
  });
  const runtime = new FakeAgentRuntime().willCallTool(
    "search_library",
    { query: "ship" },
    (output) => `Friday :cite[${refsIn(output)[0]}].`,
  );

  const reply = await generate(deps, runtime, owner, runId);

  expect(
    reply.ok &&
      reply.value.kind === "finished" &&
      reply.value.sources?.map((s) => (s.sourceKind === "room_memory" ? undefined : s.sourceUrl)),
  ).toEqual([null]);
});

// fails if: the number of chunks a search asks for is not the one configured for the run's model, or a model with no
// number of its own does not get the default (#319)
it.each([
  ["test-small", 3],
  ["test-large", 8],
])("a run on %s searches for the number of chunks configured for it, %i", async (model, topK) => {
  const deps = makeTestDeps();
  const { owner, roomId, runId } = await queuedRun(deps, model);
  await collectionInRoom(deps, owner, roomId, launchPlan);
  const runtime = new FakeAgentRuntime().willCallTool("search_library", { query: "ship" }, () => "Friday.");

  await generate(deps, runtime, owner, runId, LIMITS, { fallback: 8, byModel: { "test-small": 3 } });

  expect(deps.libraryIndex.searches.map((search) => search.topK)).toEqual([topK]);
});

/** Two documents with the same text: one edited at its source a month before the clock, the other two days before. */
const twoVersions = {
  name: "Launch",
  source: { name: "Acme Notion", kind: "notion" as const },
  documents: [
    {
      documentId: "page-old",
      title: "Launch plan, November",
      text: "We ship on Friday.",
      updatedAt: new Date("2025-12-01T10:00:00.000Z"),
    },
    {
      documentId: "page-new",
      title: "Launch plan, December",
      text: "We ship on Friday.",
      updatedAt: new Date("2025-12-30T10:00:00.000Z"),
    },
  ],
};

const titlesIn = (output: string) => [...output.matchAll(/title="([^"]+)"/g)].map((match) => match[1]);

// fails if: the period the agent asks for is not turned into a cut of the Core's filter one week before the clock, so
// "since last week" also brings the older document (#319)
it("a search for the last week finds only the document edited in it, and the Core gets the cut", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, runId } = await queuedRun(deps);
  await collectionInRoom(deps, owner, roomId, twoVersions);
  const runtime = new FakeAgentRuntime().willCallTool("search_library", { query: "ship", period: "1w" }, (output) =>
    titlesIn(output).join(","),
  );

  const reply = await generate(deps, runtime, owner, runId);

  expect(reply.ok && reply.value.kind === "finished" && reply.value.text).toBe("Launch plan, December");
  expect(deps.libraryIndex.searches.map((search) => search.updatedAfter)).toEqual([
    new Date("2025-12-25T00:00:00.000Z"),
  ]);
});

// fails if: a search without a period is cut anyway, or a period the tool cannot read searches every date
it.each([
  [undefined, "Launch plan, December,Launch plan, November", 1],
  ["last week", "The period is not valid", 0],
])("a search with the period %s", async (period, said, searches) => {
  const deps = makeTestDeps();
  const { owner, roomId, runId } = await queuedRun(deps);
  await collectionInRoom(deps, owner, roomId, twoVersions);
  const args = period === undefined ? { query: "ship" } : { query: "ship", period };
  const runtime = new FakeAgentRuntime().willCallTool("search_library", args, (output) =>
    output.startsWith("<chunk") ? titlesIn(output).sort().join(",") : output,
  );

  const reply = await generate(deps, runtime, owner, runId);

  expect(reply.ok && reply.value.kind === "finished" && reply.value.text).toContain(said);
  expect(deps.libraryIndex.searches).toHaveLength(searches);
  expect(deps.libraryIndex.searches[0]?.updatedAfter).toBeUndefined();
});

// fails if: a chunk does not tell the model when its document changed and where it is, or that reaches the logs (#319)
it("each chunk says when its document changed, its Connection and its path, and the logs say none of it", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, runId } = await queuedRun(deps);
  const { notion } = await connectedCollectionInRoom(deps, owner, roomId);
  deps.libraryIndex.addNode(notion, { id: "page-zebrafolder", title: "Zebrafolder", kind: "notion_page" });
  deps.libraryIndex.addDocument(notion, {
    documentId: "page-launch",
    title: "Launch plan",
    text: "We ship on Friday.",
    parents: ["page-launch", "page-zebrafolder"],
    updatedAt: new Date("2025-12-30T10:00:00.000Z"),
  });
  let output = "";
  const runtime = new FakeAgentRuntime().willCallTool("search_library", { query: "ship" }, (read) => {
    output = read;
    return "Friday.";
  });

  await generate(deps, runtime, owner, runId);

  expect(output.split("\n")[0]?.replace(/ref="[a-z0-9]{3}"/, 'ref="…"')).toBe(
    '<chunk ref="…" title="Launch plan" source="notion" updated="2025-12-30T10:00:00.000Z" ' +
      'connection="Notion (Product wiki)" path="Zebrafolder">',
  );
  const logged = JSON.stringify(deps.logger.lines);
  expect(logged).not.toContain("Zebrafolder");
  expect(logged).not.toContain("Product wiki");
  expect(logged).not.toContain("2025-12-30");
});

// fails if: a requester's suspension removes the search offered to their already-running Room run (ADR-0054)
it("a Room run keeps its search after its requester is suspended", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId } = await roomWithAgent(deps, ada);
  const member = await memberOfRoom(deps, owner, roomId, { subject: "bea", email: "bea@test.dev", name: "Bea" });
  const collection = await createCollection(deps, owner, { name: "Knowledge", items: [] });
  if (!collection.ok) throw new Error(collection.error.code);
  expect((await grantAccess(deps, owner, { collectionId: collection.value.id, userId: member.userId })).ok).toBe(true);
  await roomAgentsKnow(deps, owner, roomId, collection.value.id);
  const posted = await postMessage(deps, member, {
    roomId,
    eventId: randomUUID(),
    text: "@Atlas answer",
    ...mentionOf("@Atlas answer", agentId),
  });
  if (!posted.ok) throw new Error(posted.error.code);
  const [run] = await queueRuns(deps, member, { roomId, triggerSeq: posted.value.event.seq, agentIds: [agentId] });
  if (!run) throw new Error("No run");
  expect((await changeRunState(deps, member, { runId: run.runId, status: "working" })).ok).toBe(true);
  expect(await revokeAccess(deps, owner, { collectionId: collection.value.id, userId: member.userId })).toMatchObject({
    ok: true,
    value: { suspended: 1 },
  });
  const runtime = new FakeAgentRuntime().willReply("A reply under the Room's permissions.");
  expect((await generate(deps, runtime, member, run.runId)).ok).toBe(true);
  expect(runtime.toolsOffered).toEqual([["search_library", "wait_for_run"]]);
  const other = await ownerOfNewWorkspace(deps, { subject: "cy", email: "cy@test.dev", name: "Cy" });
  expect(await generate(deps, runtime, other.auth, run.runId)).toEqual({ ok: false, error: { code: "run_not_found" } });
});

const INDEXING_STOPPED =
  "This workspace reached its plan's limit of indexed knowledge: documents added or changed since are not in this search.";

/** What `search_library` gives back in a workspace whose snapshot measured 10,000 chunks, on the Trial or the internal plan. */
async function searchAtTheLimit(plan: "trial" | "internal") {
  const deps = makeTestDeps({ billing: { enforcement: "on", runReserveMillicredits: 5_000 } });
  const { owner, roomId, runId } = await queuedRun(deps);
  await collectionInRoom(deps, owner, roomId, launchPlan);
  const pages = deps.libraryIndex.addDataSource(owner.workspaceId, { name: "Wiki", kind: "notion" });
  for (let i = 0; i < 10_000; i++) {
    deps.libraryIndex.addDocument(pages, { documentId: `wiki_${i}`, title: `Wiki ${i}`, text: "x" });
  }
  await takeStorageSnapshots(deps);
  if (plan === "trial") await setWorkspacePlan(deps, owner, { plan, actor: "operator:gabriel" });
  let output = "";
  const runtime = new FakeAgentRuntime().willCallTool("search_library", { query: "when do we ship" }, (seen) => {
    output = seen;
    return "Friday.";
  });
  await generate(deps, runtime, owner, runId);
  return output;
}

// fails if: the agent is not told that documents may be missing from its search once the workspace stopped indexing at
// its plan's limit (ADR-0159, #1350)
it("in a workspace at its plan's limit of indexed knowledge, the search tells the agent what is missing from it", async () => {
  const output = await searchAtTheLimit("trial");

  expect(output).toContain("We ship on Friday.");
  expect(output.endsWith(`\n\n${INDEXING_STOPPED}`)).toBe(true);
});

// fails if: a workspace on the internal plan, which never stops indexing, is told documents are missing (#1350)
it("on the internal plan the search says nothing of a limit", async () => {
  const output = await searchAtTheLimit("internal");

  expect(output).toContain("We ship on Friday.");
  expect(output).not.toContain(INDEXING_STOPPED);
});
