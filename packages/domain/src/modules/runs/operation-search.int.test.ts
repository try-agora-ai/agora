import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { FakeAgentRuntime } from "../../testing/fakes/agent-runtime.ts";
import { FakeToolServer } from "../../testing/fakes/tool-server.ts";
import { ownerOfNewWorkspace } from "../../testing/people.ts";
import { memberOfRoom, roomWithAgent } from "../../testing/runs.ts";
import { giveAtlasTools } from "../../testing/tools.ts";
import { enableWorkspaceFeature } from "../identity/index.ts";
import {
  classifyToolOperations,
  completeToolOAuth,
  createCollection,
  createTool,
  retireTool,
  setGovernance,
  startToolOAuth,
} from "../library/index.ts";
import { postMessage } from "../rooms/index.ts";
import { beginGeneration } from "./begin-generation.ts";
import { changeRunState } from "./change-run-state.ts";
import { generateRunReply, type ResumedReply } from "./generate-run-reply.ts";
import { queueRuns } from "./queue-runs.ts";
import type { RunLimits } from "./run-budget.ts";
import { findRun } from "./runs.repo.ts";
import { runTools } from "./tool-gateway.ts";

// #1404 (ADR-0167): above 20 operations, in a workspace with the `operation_search` feature, the operations of the
// Tools are deferred: the run declares its fixed tools and `find_operations`, and an operation reaches the model only
// once the search, or a call by its exact name, loads it. The Tools' servers are faked in memory.

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const bob = { subject: "google-bob", email: "bob@globex.test", name: "Bob" };
const TOKEN = "lin_api_dedicated-account";
const LINEAR = "https://mcp.linear.test/mcp";
const LIMITS: RunLimits = { maxSteps: 64, maxActiveMs: 1_800_000, maxCostMicroUsd: 5_000_000 };
const FIXED = ["find_operations", "wait_for_run"];

/** `count` operations: `create_issue`, `list_issues`, then `operation_<n>`, each with a description of its own. */
function operationsOf(count: number) {
  const named = [
    { name: "create_issue", description: "Create an issue in a team.", readOnlyHint: false },
    { name: "list_issues", description: "List the issues of a team.", readOnlyHint: true },
  ];
  const rest = Array.from({ length: Math.max(0, count - named.length) }, (_, index) => ({
    name: `operation_${index + 1}`,
    description: `Do thing number ${index + 1}.`,
    readOnlyHint: true,
  }));
  return [...named, ...rest].slice(0, count).map((each) => ({ ...each, inputSchema: { type: "object" } }));
}

/** A Tool named `name` of `owner`'s workspace, on its own fake server, with every operation but writes marked Read. */
async function toolWith(
  deps: TestDeps,
  server: FakeToolServer,
  owner: AuthContext,
  input: { name: string; url: string; count: number; off?: string[] | undefined },
): Promise<string> {
  const operations = operationsOf(input.count);
  server.serve(input.url, TOKEN, operations);
  const created = await createTool(deps, owner, {
    name: input.name,
    serverUrl: input.url,
    token: TOKEN,
    accountName: "agora-bot@acme.test",
    audienceCollectionId: null,
  });
  if (!created.ok) throw new Error(created.error.code);
  const classified = await classifyToolOperations(deps, owner, {
    toolId: created.value.id,
    operations: operations.map((each) => ({
      name: each.name,
      access: input.off?.includes(each.name)
        ? ("off" as const)
        : each.readOnlyHint
          ? ("read" as const)
          : ("write" as const),
    })),
  });
  if (!classified.ok) throw new Error(classified.error.code);
  return created.value.id;
}

async function setUp(input: { count: number; feature?: boolean; off?: string[] } = { count: 300 }) {
  const server = new FakeToolServer();
  const deps = makeTestDeps({ toolServer: server });
  const { owner, roomId, agentId } = await roomWithAgent(deps, ada, "@Atlas hello");
  const toolId = await toolWith(deps, server, owner, {
    name: "Linear",
    url: LINEAR,
    count: input.count,
    off: input.off,
  });
  server.willAnswer(LINEAR, "list_issues", { text: "ENG-1 is open", isError: false });
  await giveAtlasTools(deps, owner, agentId, [toolId]);
  if (input.feature !== false) await enableWorkspaceFeature(deps, owner, "operation_search");
  return { deps, server, owner, roomId, agentId, toolId };
}

/** `person` asks in the Room; their run of Atlas works its first generation with `runtime`. */
async function generate(
  deps: TestDeps,
  person: AuthContext,
  roomId: string,
  agentId: string,
  runtime: FakeAgentRuntime,
  options: {
    routine?: { id: string; name: string };
    resume?: (permissionsVersion: number) => ResumedReply;
    spentSteps?: number;
    onSpent?: (steps: number) => void;
  } = {},
) {
  const posted = await postMessage(deps, person, {
    roomId,
    eventId: randomUUID(),
    text: "What is open?",
    ...(options.routine && { routine: options.routine }),
  });
  if (!posted.ok) throw new Error(posted.error.code);
  const [run] = await queueRuns(deps, person, { roomId, triggerSeq: posted.value.event.seq, agentIds: [agentId] });
  if (!run) throw new Error("no run was queued");
  await changeRunState(deps, person, { runId: run.runId, status: "working" });
  const begun = await beginGeneration(deps, person, { runId: run.runId });
  if (!begun.ok) throw new Error(begun.error.code);
  const reply = await generateRunReply({ ...deps, agentRuntime: runtime }, person, {
    runId: run.runId,
    contextTokens: 1000,
    runWait: { pollMs: 2_000, maxMs: 600_000 },
    searchTopK: { fallback: 8, byModel: {} },
    signal: new AbortController().signal,
    limits: LIMITS,
    spent: { steps: options.spentSteps ?? 0, activeMs: 0, costMicroUsd: 0 },
    onSpent: (spent) => options.onSpent?.(spent.steps),
    unknownUsageCalls: 0,
    onProgress: () => undefined,
    pauseOnWrites: true,
    ...(options.resume && { resume: options.resume(begun.value.permissionsVersion) }),
  });
  return { reply, runId: run.runId, permissionsVersion: begun.value.permissionsVersion };
}

const textOf = (reply: Awaited<ReturnType<typeof generate>>["reply"]) =>
  reply.ok && reply.value.kind === "finished" ? reply.value.text : `not finished: ${JSON.stringify(reply)}`;

// fails if: a run with 300 operations declares any of them before it loads it, or loads more than the search found
it("a run with 300 operations declares only its fixed tools and the search, and loads what the search finds", async () => {
  const { deps, server, owner, roomId, agentId } = await setUp();
  const runtime = new FakeAgentRuntime().willCallTools(
    [
      { tool: "find_operations", args: { query: "list issues", limit: "1" } },
      { tool: "linear_acme__list_issues", args: {} },
    ],
    (outputs) => outputs.join("\n---\n"),
  );

  const { reply } = await generate(deps, owner, roomId, agentId, runtime);

  expect(runtime.toolsDeclared).toEqual([FIXED]);
  // The 300 operations, the two fixed tools and, deferred until the search names a Tool the agent lacks, request_tool.
  expect(runtime.toolsOffered[0]).toHaveLength(303);
  expect(runtime.toolsLoaded).toEqual([["linear_acme__list_issues"]]);
  const [found, called] = textOf(reply).split("\n---\n");
  expect(found).toBe(
    "- linear_acme__list_issues: List the issues of a team. (Read)\nLoaded: available from your next call.",
  );
  expect(called).toContain("ENG-1 is open");
  expect(server.requests.filter((request) => request.kind === "call")).toHaveLength(1);
  // D4: the instructions name every deferred operation, by Tool.
  const prompt = runtime.calls[0]?.systemPrompt ?? "";
  expect(prompt).toContain("- linear_acme: create_issue, list_issues, operation_1, operation_10, operation_100,");
  expect(prompt).toContain("operation_298");
});

// fails if: below the threshold, or without the feature, the run changes in any way
it.each([
  ["20 operations, with the feature", { count: 20 }, 20],
  ["300 operations, without the feature", { count: 300, feature: false }, 300],
])("%s: every operation is declared and the search is not offered", async (_, input, declared) => {
  const { deps, owner, roomId, agentId } = await setUp(input);
  const runtime = new FakeAgentRuntime().willReply("Nothing.");

  await generate(deps, owner, roomId, agentId, runtime);

  expect(runtime.toolsDeclared[0]).toHaveLength(declared + 1);
  expect(runtime.toolsDeclared[0]).not.toContain("find_operations");
  expect(runtime.toolsOffered).toEqual(runtime.toolsDeclared);
  expect(runtime.calls[0]?.systemPrompt).not.toContain("find_operations");
});

// fails if: a deferred operation called by its exact name is refused as unknown, or runs before it is declared
it("a deferred operation called by its name loads, and the next call runs it", async () => {
  const { deps, server, owner, roomId, agentId } = await setUp();
  const runtime = new FakeAgentRuntime().willCallTools(
    [
      { tool: "linear_acme__list_issues", args: {} },
      { tool: "linear_acme__list_issues", args: {} },
    ],
    (outputs) => outputs.join("\n---\n"),
  );

  const { reply } = await generate(deps, owner, roomId, agentId, runtime);

  const [first, second] = textOf(reply).split("\n---\n");
  expect(first).toBe("Loaded linear_acme__list_issues: call it again to use it.");
  expect(second).toContain("ENG-1 is open");
  expect(server.requests.filter((request) => request.kind === "call")).toHaveLength(1);
});

// fails if: a write found by the search runs, or pauses without the Room's approval, or the resume loses it
it("a write found by the search asks the Room's approval, and the pause keeps it loaded", async () => {
  const { deps, server, owner, roomId, agentId } = await setUp();
  const runtime = new FakeAgentRuntime().willAskApproval(
    "linear_acme__create_issue",
    { title: "Bug" },
    { first: [{ tool: "find_operations", args: { query: "select:linear_acme__create_issue" } }] },
  );

  const { reply } = await generate(deps, owner, roomId, agentId, runtime);

  if (!reply.ok || reply.value.kind !== "approval_needed") throw new Error(`no approval: ${JSON.stringify(reply)}`);
  expect(reply.value.action.operation).toBe("create_issue");
  expect(reply.value.transcript.loaded).toEqual(["linear_acme__create_issue"]);
  expect(server.requests.filter((request) => request.kind === "call")).toEqual([]);
});

// fails if: the search finds an operation of another workspace, by words or by its exact name
it("the search of one workspace never finds an operation of another", async () => {
  const { deps, server, owner, roomId, agentId } = await setUp();
  const globex = await ownerOfNewWorkspace(deps, bob);
  await toolWith(deps, server, globex.auth, { name: "Payroll", url: "https://mcp.payroll.test/mcp", count: 30 });
  const runtime = new FakeAgentRuntime().willCallTools(
    [
      { tool: "find_operations", args: { query: "payroll" } },
      { tool: "find_operations", args: { query: "select:payroll_acme__operation_1" } },
    ],
    (outputs) => outputs.join("\n---\n"),
  );

  const { reply } = await generate(deps, owner, roomId, agentId, runtime);

  const [byWords, byName] = textOf(reply).split("\n---\n");
  expect(byWords).toBe(
    "No operation matches. Try other words, or the exact names listed in your instructions. Your Tools:\n- linear_acme: Linear, 300 operations",
  );
  expect(byName).toBe("- payroll_acme__operation_1: no operation of yours is named so.");
  expect(runtime.toolsLoaded).toEqual([[]]);
});

// fails if: the search offers an operation the Owner turned off, or hides that it exists and who resolves it
it("an operation the Owner turned off is named as not available, never loaded", async () => {
  const { deps, owner, roomId, agentId } = await setUp({ count: 300, off: ["create_issue"] });
  const runtime = new FakeAgentRuntime().willCallTool("find_operations", { query: "create issue" }, (output) => output);

  const { reply } = await generate(deps, owner, roomId, agentId, runtime);

  expect(textOf(reply)).toBe(
    [
      "- linear_acme__list_issues: List the issues of a team. (Read)",
      "- linear_acme__create_issue: exists, not available in this Room: an Owner of the workspace turned it off.",
      "Loaded: available from your next call.",
    ].join("\n"),
  );
  expect(runtime.toolsOffered[0]).not.toContain("linear_acme__create_issue");
});

// fails if: an operation of a Tool retired after the search still runs, or is still found
it("a Tool retired after the search is no longer found, and its loaded operation does nothing", async () => {
  const { deps, server, owner, roomId, agentId, toolId } = await setUp();
  const runtime = new FakeAgentRuntime().willCallTools(
    [
      { tool: "find_operations", args: { query: "select:linear_acme__list_issues" } },
      {
        tool: "linear_acme__list_issues",
        args: {},
        before: async () => {
          const retired = await retireTool(deps, owner, { toolId });
          if (!retired.ok) throw new Error(retired.error.code);
        },
      },
      { tool: "find_operations", args: { query: "select:linear_acme__list_issues" } },
    ],
    (outputs) => outputs.join("\n---\n"),
  );

  const { reply } = await generate(deps, owner, roomId, agentId, runtime);

  const [, called, again] = textOf(reply).split("\n---\n");
  expect(called).toBe("This Tool is not available in this Room now: nothing was done.");
  expect(again).toBe("- linear_acme__list_issues: no operation of yours is named so.");
  expect(server.requests.filter((request) => request.kind === "call")).toEqual([]);
});

const SUGGESTION =
  "- The Tool GitHub (github_acme) is in the workspace but was not given to you: ask the Owners for it with request_tool, and tell who asked.";

/** The Room of `setUp` with a Tool GitHub of the workspace Atlas was not given. */
async function withGitHub() {
  const set = await setUp();
  await toolWith(set.deps, set.server, set.owner, { name: "GitHub", url: "https://mcp.github.test/mcp", count: 3 });
  // ADR-0168: a Tool connected is every active agent's; the editor leaves Atlas with Linear only.
  await giveAtlasTools(set.deps, set.owner, set.agentId, [set.toolId]);
  return set;
}
const searchGitHub = () =>
  new FakeAgentRuntime().willCallTool("find_operations", { query: "github" }, (output) => output);

// fails if: the search names a Tool the agent lacks to a Room whose people all see the workspace's Tools
it("the search names a Tool of the workspace the agent lacks, when every person of the Room sees the Tools", async () => {
  const { deps, owner, roomId, agentId } = await withGitHub();
  const runtime = searchGitHub();

  const { reply } = await generate(deps, owner, roomId, agentId, runtime);

  expect(textOf(reply)).toBe(SUGGESTION);
});

// fails if: a Tool the agent lacks is named in a Room with a person who cannot see the workspace's Tools
it("once a person who cannot see the Tools joins the Room, the search names no Tool the agent lacks", async () => {
  const { deps, owner, roomId, agentId } = await withGitHub();
  const governed = await setGovernance(deps, owner, { agentCreation: { rule: "owners", groupIds: [] } });
  if (!governed.ok) throw new Error(governed.error.code);
  await memberOfRoom(deps, owner, roomId, bea);
  const runtime = searchGitHub();

  const { reply } = await generate(deps, owner, roomId, agentId, runtime);

  expect(textOf(reply)).toBe(
    "No operation matches. Try other words, or the exact names listed in your instructions. Your Tools:\n- linear_acme: Linear, 300 operations",
  );
});

// fails if: a Routine's run, which nobody in the conversation asked for, is told of a Tool the agent lacks
it("a run a Routine asked for is told of no Tool the agent lacks", async () => {
  const { deps, owner, roomId, agentId } = await withGitHub();
  const runtime = searchGitHub();

  const { reply } = await generate(deps, owner, roomId, agentId, runtime, {
    routine: { id: randomUUID(), name: "Daily" },
  });

  expect(textOf(reply)).not.toContain("GitHub");
});

// fails if: a paused reply that goes on may load past the run's limit, its loads before the pause not counted
it("the operations loaded before a pause count in the run's limit of 40 when it goes on, even one that left the Tool", async () => {
  const { deps, owner, roomId, agentId } = await setUp();
  const posted = await postMessage(deps, owner, { roomId, eventId: randomUUID(), text: "Go on" });
  if (!posted.ok) throw new Error(posted.error.code);
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: posted.value.event.seq, agentIds: [agentId] });
  if (!run) throw new Error("no run was queued");
  // 39 that the Tool still offers, and one that left it after the pause: all 40 were loaded in this Run.
  const loadedBefore = [
    ...Array.from({ length: 39 }, (_, index) => `linear_acme__operation_${index + 1}`),
    "linear_acme__operation_that_left",
  ];
  const { tools } = await runTools(deps, owner, {
    runId: run.runId,
    roomId,
    agentId,
    agentVersionId: await agentVersionOf(deps, owner, run.runId),
    topK: 8,
    received: [],
    step: () => true,
    permissionsVersion: null,
    onPermissionsChanged: () => undefined,
    runWait: { pollMs: 2_000, maxMs: 600_000 },
    onProgress: () => undefined,
    loadedBefore,
  });
  const search = tools.find((tool) => tool.name === "find_operations");
  if (!search || "inputSchema" in search) throw new Error("no search was offered");

  const output = await search.execute({ query: "select:linear_acme__list_issues" }, new AbortController().signal);

  expect(output.outcome).toBe("limit_reached");
  expect(output.load).toBe(undefined);
  expect(output.content.split("\n")[0]).toBe(
    "- linear_acme__list_issues: List the issues of a team. (Read, not loaded)",
  );
});

async function agentVersionOf(deps: TestDeps, auth: AuthContext, runId: string): Promise<string> {
  const run = await findRun(deps.db, auth, runId);
  if (!run) throw new Error("no run");
  return run.agentVersionId;
}

// fails if: an operation of a personal Tool found by the search reaches the server without the requester's account
it("an operation of a personal Tool found by the search asks who asked to connect their own account", async () => {
  const { deps, server, owner, roomId, agentId, toolId: linearId } = await setUp();
  const github = "https://mcp.github.test/mcp";
  server.serve(github, "shared-token", operationsOf(25));
  server.alsoTakes(github, "bea-token");
  const started = await startToolOAuth(deps, owner, {
    name: "GitHub",
    serverUrl: github,
    audienceCollectionId: null,
    accountMode: "personal",
  });
  if (!started.ok) throw new Error(started.error.code);
  const installed = await completeToolOAuth(
    deps,
    owner,
    deps.connectionCredentials.approveMcp(started.value.authorizationUrl, "shared-token"),
  );
  if (!installed.ok) throw new Error(installed.error.code);
  const { toolId } = installed.value;
  await classifyToolOperations(deps, owner, { toolId, operations: [{ name: "list_issues", access: "read" }] });
  await giveAtlasTools(deps, owner, agentId, [linearId, toolId]);
  const member = await memberOfRoom(deps, owner, roomId, bea);
  const runtime = new FakeAgentRuntime().willAskApproval(
    "github__list_issues",
    {},
    { first: [{ tool: "find_operations", args: { query: "select:github__list_issues" } }] },
  );

  const { reply } = await generate(deps, member, roomId, agentId, runtime);

  if (!reply.ok || reply.value.kind !== "approval_needed") throw new Error(`no request: ${JSON.stringify(reply)}`);
  expect(reply.value.action.needsAccount).toBe(true);
  expect(server.requests.filter((request) => request.kind === "call")).toEqual([]);
});

// fails if: the search tells a Room of a Tool whose audience is a Collection the Room does not have
it("an operation of a Tool for a Collection the Room lacks is never named by the search", async () => {
  const { deps, server, owner, roomId, agentId, toolId } = await setUp();
  const dataSourceId = deps.libraryIndex.addDataSource(owner.workspaceId, { name: "HR wiki", kind: "notion" });
  const hr = await createCollection(deps, owner, { name: "HR", items: [{ dataSourceId }] });
  if (!hr.ok) throw new Error(hr.error.code);
  const payroll = "https://mcp.payroll.test/mcp";
  server.serve(payroll, TOKEN, operationsOf(3));
  const created = await createTool(deps, owner, {
    name: "Payroll",
    serverUrl: payroll,
    token: TOKEN,
    accountName: "hr@acme.test",
    audienceCollectionId: hr.value.id,
  });
  if (!created.ok) throw new Error(created.error.code);
  await classifyToolOperations(deps, owner, {
    toolId: created.value.id,
    operations: [{ name: "create_issue", access: "off" }],
  });
  await giveAtlasTools(deps, owner, agentId, [toolId, created.value.id]);
  const runtime = new FakeAgentRuntime().willCallTool(
    "find_operations",
    { query: "payroll create" },
    (output) => output,
  );

  const { reply } = await generate(deps, owner, roomId, agentId, runtime);

  expect(textOf(reply)).not.toContain("Payroll");
  expect(textOf(reply)).not.toContain("payroll_");
});

// fails if: select: loads more than the search's limit, 5 by default and the one asked for
it.each([
  ["no limit", {}, 5],
  ["a limit of 1", { limit: "1" }, 1],
  ["a limit of 50", { limit: "50" }, 6],
])("select: with six names and %s loads at most the limit", async (_, extra, expected) => {
  const { deps, owner, roomId, agentId } = await setUp();
  const names = Array.from({ length: 6 }, (_, index) => `linear_acme__operation_${index + 1}`);
  const runtime = new FakeAgentRuntime().willCallTool(
    "find_operations",
    { query: `select:${names.join(",")}`, ...extra },
    (output) => output,
  );

  const { reply } = await generate(deps, owner, roomId, agentId, runtime);

  expect(runtime.toolsLoaded).toEqual([names.slice(0, expected)]);
  expect(
    textOf(reply)
      .split("\n")
      .filter((line) => line.startsWith("- ")),
  ).toHaveLength(expected);
});

// ADR-0167, the orchestrator's decision on #1404 (round 3): the limits of 40 and 128 hold per generation, over what is
// declared to the model, since they bound the request; what the whole Run spends is bound by its accumulated steps.
// fails if: a generation that starts over declares what an earlier one loaded, or its searches do not take the Run's
// accumulated steps
it("a generation that starts over declares nothing an earlier one loaded, and its search takes the Run's steps", async () => {
  const { deps, owner, roomId, agentId } = await setUp();
  const earlier = Array.from({ length: 40 }, (_, index) => `linear_acme__operation_${index + 1}`);
  const runtime = new FakeAgentRuntime().willCallTool(
    "find_operations",
    { query: "select:linear_acme__list_issues" },
    (output) => output,
  );
  const steps: number[] = [];

  const { reply } = await generate(deps, owner, roomId, agentId, runtime, {
    // A pause of another version of the Room's permissions: the generation starts over from the Room.
    resume: (version) => ({
      transcript: { messages: [], pausedCallId: "call_1", loaded: earlier },
      result: "done",
      sources: [],
      permissionsVersion: version + 1,
    }),
    spentSteps: 10,
    onSpent: (spent) => steps.push(spent),
  });

  expect(runtime.toolsDeclared).toEqual([FIXED]);
  expect(runtime.toolsLoaded).toEqual([["linear_acme__list_issues"]]);
  expect(textOf(reply)).toBe(
    "- linear_acme__list_issues: List the issues of a team. (Read)\nLoaded: available from your next call.",
  );
  // The 10 the Run spent before, the two calls to the model, and the search itself.
  expect(steps.at(-1)).toBe(13);
});
