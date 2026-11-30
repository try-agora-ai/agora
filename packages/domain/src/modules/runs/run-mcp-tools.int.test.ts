import { randomUUID } from "node:crypto";
import { afterEach, expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { ToolTokens } from "../../ports/tool-tokens.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { type FakeLinearMcpServer, startFakeLinearMcpServer } from "../../testing/fake-linear-mcp-server.ts";
import { FakeAgentRuntime } from "../../testing/fakes/agent-runtime.ts";
import { FakeToolServer } from "../../testing/fakes/tool-server.ts";
import { collectionInRoom, roomAgentsForget } from "../../testing/library.ts";
import { ownerOfNewWorkspace } from "../../testing/people.ts";
import { roomWithAgent } from "../../testing/runs.ts";
import { giveAtlasTools, linearTool, toolServerFor } from "../../testing/tools.ts";
import {
  classifyToolOperations,
  createCollection,
  createTool,
  getTool,
  replaceToolToken,
  retireTool,
} from "../library/index.ts";
import { listRooms, postMessage } from "../rooms/index.ts";
import { beginGeneration } from "./begin-generation.ts";
import { generateRunReply } from "./generate-run-reply.ts";
import { queueRuns } from "./queue-runs.ts";
import type { RunLimits } from "./run-budget.ts";

// #384: the Tools of a run, as the Tool Gateway builds them from the agent version's Tools that apply in the Room
// (ADR-0064), against the fake Linear on the network, through the real MCP client.

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bob = { subject: "google-bob", email: "bob@globex.test", name: "Bob" };
const TOKEN = "lin_api_dedicated-account";
const LIMITS: RunLimits = { maxSteps: 64, maxActiveMs: 1_800_000, maxCostMicroUsd: 5_000_000 };

let linear: FakeLinearMcpServer | undefined;
afterEach(async () => {
  await linear?.close();
  linear = undefined;
});

async function withLinear() {
  linear = await startFakeLinearMcpServer(TOKEN);
  return { deps: makeTestDeps({ toolServer: toolServerFor(linear) }), linear };
}

const generate = (
  deps: Omit<TestDeps, "toolTokens"> & { toolTokens: ToolTokens },
  agentRuntime: FakeAgentRuntime,
  auth: AuthContext,
  runId: string,
  onSpent: (spent: { steps: number }) => void = () => undefined,
) =>
  generateRunReply({ ...deps, agentRuntime }, auth, {
    runId,
    contextTokens: 1000,
    runWait: { pollMs: 2_000, maxMs: 600_000 },
    searchTopK: { fallback: 8, byModel: {} },
    signal: new AbortController().signal,
    limits: LIMITS,
    spent: { steps: 0, activeMs: 0, costMicroUsd: 0 },
    onSpent,
    unknownUsageCalls: 0,
    onProgress: () => undefined,
  });

/** A Collection of `owner`'s workspace, of a data source of the faked Core, linked to no Room. */
async function collectionOf(deps: TestDeps, owner: AuthContext, name: string): Promise<string> {
  const dataSourceId = deps.libraryIndex.addDataSource(owner.workspaceId, { name: `${name} wiki`, kind: "notion" });
  const created = await createCollection(deps, owner, { name, items: [{ dataSourceId }] });
  if (!created.ok) throw new Error(created.error.code);
  return created.value.id;
}

const launch = {
  name: "Launch",
  source: { name: "Acme Notion", kind: "notion" as const },
  documents: [{ documentId: "page-launch-plan", title: "Launch plan", text: "We ship on Friday." }],
};

/** The default Room of `owner`'s workspace, the one `roomWithAgent` uses. */
async function firstRoomOf(deps: TestDeps, owner: AuthContext): Promise<{ roomId: string }> {
  const [room] = await listRooms(deps, owner);
  if (!room) throw new Error("the workspace has no default Room");
  return { roomId: room.id };
}

/** Ada's Room with Atlas given `toolIds`, and a run queued for her request. */
async function runWithTools(deps: TestDeps, setUp: (owner: AuthContext) => Promise<string[]>) {
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, ada, "@Atlas what is open?");
  await giveAtlasTools(deps, owner, agentId, await setUp(owner));
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  if (!run) throw new Error("no run was queued");
  return { owner, roomId, agentId, runId: run.runId };
}

/** A new run of Atlas for the Room's last message: one more request, in the same Room. */
async function runOf(deps: TestDeps, owner: AuthContext, roomId: string, agentId: string): Promise<string> {
  const posted = await postMessage(deps, owner, { roomId, eventId: randomUUID(), text: "And now?" });
  if (!posted.ok) throw new Error(posted.error.code);
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: posted.value.event.seq, agentIds: [agentId] });
  if (!run) throw new Error("no run was queued");
  return run.runId;
}

// fails if: a Tool whose audience is a Collection the Room does not have reaches the agent, or the server is asked
it("in a Room without the Collection of its audience, the agent is not offered the Tool", async () => {
  const { deps, linear } = await withLinear();
  const { owner, runId } = await runWithTools(deps, async (auth) => {
    const product = await collectionOf(deps, auth, "Product");
    return [
      await linearTool(deps, auth, linear, { token: TOKEN, audienceCollectionId: product, read: ["list_issues"] }),
    ];
  });
  const requestsBefore = linear.requests.length;
  const runtime = new FakeAgentRuntime().willReply("Nothing.");

  await generate(deps, runtime, owner, runId);

  expect(runtime.toolsOffered).toEqual([["wait_for_run"]]);
  expect(linear.requests.length).toBe(requestsBefore);
});

// fails if: a Tool whose audience is a Collection of the Room does not reach the agent, or reaches it under other names
it("in a Room with the Collection of its audience, the agent is offered each operation as <prefix>__<operation>", async () => {
  const { deps, linear } = await withLinear();
  const { owner, runId } = await runWithTools(deps, async (auth) => {
    const { roomId } = await firstRoomOf(deps, auth);
    const { collectionId } = await collectionInRoom(deps, auth, roomId, launch);
    return [await linearTool(deps, auth, linear, { token: TOKEN, audienceCollectionId: collectionId })];
  });
  const runtime = new FakeAgentRuntime().willReply("Nothing.");

  await generate(deps, runtime, owner, runId);

  expect(runtime.toolsOffered).toEqual([
    [
      "search_library",
      "linear_acme__create_issue",
      "linear_acme__get_issue",
      "linear_acme__list_issues",
      "wait_for_run",
    ],
  ]);
});

/** A Tool of `auth`'s workspace for the whole workspace, `list_issues` and `get_issue` marked "Read". */
const workspaceLinear = (deps: TestDeps, auth: AuthContext, server: FakeLinearMcpServer, name?: string) =>
  linearTool(deps, auth, server, { token: TOKEN, read: ["list_issues", "get_issue"], ...(name && { name }) });

const LINEAR_OPERATIONS = ["linear_acme__create_issue", "linear_acme__get_issue", "linear_acme__list_issues"];

// fails if: a Tool for the whole workspace needs a Collection in the Room, or a retired one is still offered
it("a Tool for the workspace applies in a Room without Collections; once retired, in none", async () => {
  const { deps, linear } = await withLinear();
  let toolId = "";
  const { owner, roomId, agentId, runId } = await runWithTools(deps, async (auth) => {
    toolId = await workspaceLinear(deps, auth, linear);
    return [toolId];
  });
  const offered = new FakeAgentRuntime().willReply("Open.").willReply("Open.");

  await generate(deps, offered, owner, runId);
  const retired = await retireTool(deps, owner, { toolId });
  if (!retired.ok) throw new Error(retired.error.code);
  await generate(deps, offered, owner, await runOf(deps, owner, roomId, agentId));

  expect(offered.toolsOffered).toEqual([[...LINEAR_OPERATIONS, "wait_for_run"], ["wait_for_run"]]);
});

// fails if: an agent gets a Tool of the workspace it was not given, because the Room allows it
it("an agent without the Tool is not offered it, even in a Room where it applies", async () => {
  const { deps, linear } = await withLinear();
  const { owner, runId } = await runWithTools(deps, async (auth) => {
    await workspaceLinear(deps, auth, linear, "Tracker");
    return [await workspaceLinear(deps, auth, linear)];
  });
  const runtime = new FakeAgentRuntime().willReply("Nothing.");

  await generate(deps, runtime, owner, runId);

  expect(runtime.toolsOffered).toEqual([[...LINEAR_OPERATIONS, "wait_for_run"]]);
});

// fails if: a read does not reach the server, reaches it twice or without the account's token, its result reaches
// the model without the label of the Tool and its audience, or the call is not a step of the run's limits
it("a Read operation reaches the server once with the account's token, and its result comes back labelled", async () => {
  const { deps, linear } = await withLinear();
  const { owner, runId } = await runWithTools(deps, async (auth) => [await workspaceLinear(deps, auth, linear)]);
  const authorizedBefore = linear.requests.filter((request) => request.authorized).length;
  const runtime = new FakeAgentRuntime().willCallTool("linear_acme__list_issues", { team: "ENG" }, (output) => output);
  let steps = 0;

  const reply = await generate(deps, runtime, owner, runId, (spent) => {
    steps = spent.steps;
  });

  expect(linear.calls).toEqual([{ operation: "list_issues", args: { team: "ENG" } }]);
  expect(linear.requests.filter((request) => !request.authorized).length).toBe(0);
  expect(linear.requests.length).toBeGreaterThan(authorizedBefore);
  expect(reply.ok && reply.value.kind === "finished" && reply.value.text).toBe(
    '<tool_result source="tool" tool="Linear" operation="list_issues" audience="Workspace">\n' +
      '[{"id":"ENG-1","title":"Checkout fails on Safari"}]\n' +
      "</tool_result>",
  );
  // Two calls to the model and the read between them.
  expect(steps).toBe(3);
});

// fails if: a "Needs approval" operation reaches the server from inside the agent's loop
it("a Needs approval operation does not reach the server, and the agent is told so", async () => {
  const { deps, linear } = await withLinear();
  const { owner, runId } = await runWithTools(deps, async (auth) => [await workspaceLinear(deps, auth, linear)]);
  const runtime = new FakeAgentRuntime().willCallTool(
    "linear_acme__create_issue",
    { title: "Safari checkout", team: "ENG" },
    (output) => output,
  );

  const reply = await generate(deps, runtime, owner, runId);

  expect(reply.ok && reply.value.kind === "finished" && reply.value.text).toBe(
    "This action needs approval, which is not available yet.",
  );
  expect(linear.calls).toEqual([]);
});

// fails if: an operation an Owner moves to "Needs approval" after the run's tools were built still reaches the server,
// because the call goes by the classification the tool was offered with (1st review of #404)
it("an operation moved to Needs approval during the run does not reach the server on the next call", async () => {
  const { deps, linear } = await withLinear();
  let toolId = "";
  const { owner, runId } = await runWithTools(deps, async (auth) => {
    toolId = await workspaceLinear(deps, auth, linear);
    return [toolId];
  });
  const reclassify = async () => {
    const classified = await classifyToolOperations(deps, owner, {
      toolId,
      operations: [{ name: "list_issues", access: "write" }],
    });
    if (!classified.ok) throw new Error(classified.error.code);
  };
  const runtime = new FakeAgentRuntime().willCallTools(
    [{ tool: "linear_acme__list_issues", args: {}, before: reclassify }],
    ([output]) => output ?? "",
  );

  const reply = await generate(deps, runtime, owner, runId);

  expect(reply.ok && reply.value.kind === "finished" && reply.value.text).toBe(
    "This action needs approval, which is not available yet.",
  );
  expect(linear.calls).toEqual([]);
});

// fails if: unlinking the Collection of the audience during the run lets the next call reach the server
it("unlinking the Collection of its audience during the run makes the next call give the fixed notice", async () => {
  const { deps, linear } = await withLinear();
  let collectionId = "";
  const { owner, roomId, runId } = await runWithTools(deps, async (auth) => {
    ({ collectionId } = await collectionInRoom(deps, auth, (await firstRoomOf(deps, auth)).roomId, launch));
    return [
      await linearTool(deps, auth, linear, { token: TOKEN, audienceCollectionId: collectionId, read: ["list_issues"] }),
    ];
  });
  const begun = await beginGeneration(deps, owner, { runId });
  if (!begun.ok) throw new Error(begun.error.code);
  const unlink = () => roomAgentsForget(deps, owner, roomId, collectionId);
  const runtime = new FakeAgentRuntime().willCallTools(
    [{ tool: "linear_acme__list_issues", args: {}, before: unlink }],
    ([output]) => output ?? "",
  );

  const reply = await generate(deps, runtime, owner, runId);

  expect(reply.ok && reply.value.kind).toBe("permissions_changed");
  expect(linear.calls).toEqual([]);
  expect(deps.logger.lines.filter((line) => line.msg === "run tool called").map((line) => line.outcome)).toEqual([
    "permissions_changed",
  ]);
});

// fails if: a Tool retired during the run, which changes no permission of the Room, is still called
it("a Tool retired during the run gives the fixed notice on the next call, without reaching the server", async () => {
  const { deps, linear } = await withLinear();
  let toolId = "";
  const { owner, runId } = await runWithTools(deps, async (auth) => {
    toolId = await workspaceLinear(deps, auth, linear);
    return [toolId];
  });
  const begun = await beginGeneration(deps, owner, { runId });
  if (!begun.ok) throw new Error(begun.error.code);
  const retire = async () => {
    const retired = await retireTool(deps, owner, { toolId });
    if (!retired.ok) throw new Error(retired.error.code);
  };
  const runtime = new FakeAgentRuntime().willCallTools(
    [{ tool: "linear_acme__list_issues", args: {}, before: retire }],
    ([output]) => output ?? "",
  );

  const reply = await generate(deps, runtime, owner, runId);

  expect(reply.ok && reply.value.kind === "finished" && reply.value.text).toBe(
    "This Tool is not available in this Room now: nothing was done.",
  );
  expect(linear.calls).toEqual([]);
});

// fails if: a token the server refuses leaves the Tool offered, or a new token does not bring it back
it("a token the server refuses marks the Tool to reconnect: it is not offered until an Owner gives a new one", async () => {
  const { deps, linear } = await withLinear();
  let toolId = "";
  const { owner, roomId, agentId, runId } = await runWithTools(deps, async (auth) => {
    toolId = await workspaceLinear(deps, auth, linear);
    return [toolId];
  });
  linear.acceptToken("lin_api_rotated");
  const runtime = new FakeAgentRuntime()
    .willCallTool("linear_acme__list_issues", {}, (output) => output)
    .willReply("Nothing.")
    .willReply("Nothing.");

  const refused = await generate(deps, runtime, owner, runId);
  await generate(deps, runtime, owner, await runOf(deps, owner, roomId, agentId));
  const replaced = await replaceToolToken(deps, owner, { toolId, token: "lin_api_rotated" });
  if (!replaced.ok) throw new Error(replaced.error.code);
  await generate(deps, runtime, owner, await runOf(deps, owner, roomId, agentId));

  expect(refused.ok && refused.value.kind === "finished" && refused.value.text).toBe(
    "The Tool's account needs reconnecting by an Owner of the workspace: nothing was done.",
  );
  expect(runtime.toolsOffered).toEqual([
    [...LINEAR_OPERATIONS, "wait_for_run"],
    ["wait_for_run"],
    [...LINEAR_OPERATIONS, "wait_for_run"],
  ]);
  expect(linear.calls).toEqual([]);
});

// fails if: the server's refusal during a run does not record when, as the Tool's page reads it (#405)
it("a token the server refuses during a run records the moment of the refusal", async () => {
  linear = await startFakeLinearMcpServer(TOKEN);
  const deps = makeTestDeps({
    toolServer: toolServerFor(linear),
    clock: { now: () => new Date("2026-10-24T10:30:00.000Z") },
  });
  const server = linear;
  let toolId = "";
  const { owner, runId } = await runWithTools(deps, async (auth) => {
    toolId = await workspaceLinear(deps, auth, server);
    return [toolId];
  });
  server.acceptToken("lin_api_rotated");
  const runtime = new FakeAgentRuntime()
    .willCallTool("linear_acme__list_issues", {}, (output) => output)
    .willReply("Nothing.");

  await generate(deps, runtime, owner, runId);
  const page = await getTool(deps, owner, { toolId });

  expect(page.ok && page.value.needsReconnectingSince).toEqual(new Date("2026-10-24T10:30:00.000Z"));
});

// fails if: the refusal marks the grant the run read with the Room instead of the grant of the token refused, so a token
// replaced between the two reads is refused and the Tool stays offered (1st review of #404)
it("a refused token replaced during the call marks the grant of the token the server refused", async () => {
  const { deps, linear } = await withLinear();
  let toolId = "";
  const { owner, roomId, agentId, runId } = await runWithTools(deps, async (auth) => {
    toolId = await workspaceLinear(deps, auth, linear);
    return [toolId];
  });
  // Between the Room's read (grant 1) and the vault's: an Owner gives grant 2, and the server then refuses it too.
  const replacingVault: ToolTokens = {
    async readToolToken(input) {
      linear.acceptToken("lin_api_second");
      const replaced = await replaceToolToken(deps, owner, { toolId, token: "lin_api_second" });
      if (!replaced.ok) throw new Error(replaced.error.code);
      linear.acceptToken("lin_api_third");
      return deps.toolTokens.readToolToken(input);
    },
  };
  const runtime = new FakeAgentRuntime()
    .willCallTool("linear_acme__list_issues", {}, (output) => output)
    .willReply("Nothing.");

  const refused = await generate({ ...deps, toolTokens: replacingVault }, runtime, owner, runId);
  await generate(deps, runtime, owner, await runOf(deps, owner, roomId, agentId));

  expect(refused.ok && refused.value.kind === "finished" && refused.value.text).toBe(
    "The Tool's account needs reconnecting by an Owner of the workspace: nothing was done.",
  );
  expect(runtime.toolsOffered).toEqual([[...LINEAR_OPERATIONS, "wait_for_run"], ["wait_for_run"]]);
  expect(linear.calls).toEqual([]);
});

// fails if: an argument or a result of an operation reaches the log (ADR-0014)
it("neither the arguments nor the result of an operation reach the log", async () => {
  const CANARY = "zzcanary-issue-7f3a";
  const { deps, linear } = await withLinear();
  const { owner, runId } = await runWithTools(deps, async (auth) => [await workspaceLinear(deps, auth, linear)]);
  // The fake Linear answers `get_issue` with the id it was asked: the canary is in the argument and in the result.
  const runtime = new FakeAgentRuntime().willCallTool("linear_acme__get_issue", { id: CANARY }, () => "Found it.");

  await generate(deps, runtime, owner, runId);

  expect(linear.calls).toEqual([{ operation: "get_issue", args: { id: CANARY } }]);
  expect(JSON.stringify(deps.logger.lines)).not.toContain(CANARY);
  expect(deps.logger.lines.filter((line) => line.msg === "run tool called")).toEqual([
    expect.objectContaining({ tool: "mcp", operation: "get_issue", outcome: "ok" }),
  ]);
});

// fails if: the Tools of another workspace reach an agent of this one
it("a run is offered only the Tools of its own workspace", async () => {
  const { deps, linear } = await withLinear();
  const other = await ownerOfNewWorkspace(deps, bob);
  await workspaceLinear(deps, other.auth, linear, "Globex Linear");
  const { owner, runId } = await runWithTools(deps, async (auth) => [await workspaceLinear(deps, auth, linear)]);
  const runtime = new FakeAgentRuntime().willReply("Nothing.");

  await generate(deps, runtime, owner, runId);

  expect(runtime.toolsOffered).toEqual([[...LINEAR_OPERATIONS, "wait_for_run"]]);
});

// fails if: a result of any size reaches the model whole, or is cut in the middle of a character, or without a notice
it("a result over 16 KB reaches the model cut, with the notice of the cut", async () => {
  const toolServer = new FakeToolServer();
  const url = "https://mcp.linear.test/mcp";
  toolServer.serve(url, TOKEN, [
    { name: "list_issues", description: "List issues", inputSchema: { type: "object" }, readOnlyHint: true },
  ]);
  toolServer.willAnswer(url, "list_issues", { text: `${"a".repeat(16 * 1024 - 1)}é and more`, isError: false });
  const deps = makeTestDeps({ toolServer });
  const { owner, runId } = await runWithTools(deps, async (auth) => {
    const created = await createTool(deps, auth, {
      name: "Linear",
      serverUrl: url,
      token: TOKEN,
      accountName: "agora-bot@acme.test",
      audienceCollectionId: null,
    });
    if (!created.ok) throw new Error(created.error.code);
    await classifyToolOperations(deps, auth, {
      toolId: created.value.id,
      operations: [{ name: "list_issues", access: "read" }],
    });
    return [created.value.id];
  });
  const runtime = new FakeAgentRuntime().willCallTool("linear_acme__list_issues", {}, (output) => output);

  const reply = await generate(deps, runtime, owner, runId);

  const text = reply.ok && reply.value.kind === "finished" ? reply.value.text : "";
  const body = text.split("\n")[1] ?? "";
  expect(body).toBe("a".repeat(16 * 1024 - 1));
  expect(text.endsWith("\n[The result was cut at 16 KB.]\n</tool_result>")).toBe(true);
});

// #1401 (ADR-0166): each Tool's actions are named by its own stable prefix, `<service>_<alias>`, and say its account.

// fails if (P1): two Tools of the same service give actions the model cannot tell apart, by name or by description
it("two Linear Tools give actions named and described by their own accounts", async () => {
  const { deps, linear } = await withLinear();
  const { owner, runId } = await runWithTools(deps, async (auth) => [
    await linearTool(deps, auth, linear, { token: TOKEN, read: ["list_issues"] }),
    await linearTool(deps, auth, linear, { token: TOKEN, accountName: "bot@parygon.test", read: ["list_issues"] }),
  ]);
  const runtime = new FakeAgentRuntime().willReply("Nothing.");

  await generate(deps, runtime, owner, runId);

  // Both Tools are created in the same instant of the test's clock, so their order is not the question here.
  expect(runtime.toolsOffered.map((names) => [...names].sort())).toEqual([
    [
      "linear_acme__create_issue",
      "linear_acme__get_issue",
      "linear_acme__list_issues",
      "linear_parygon__create_issue",
      "linear_parygon__get_issue",
      "linear_parygon__list_issues",
      "wait_for_run",
    ],
  ]);
  const described = new Map(runtime.toolsDescribed[0]?.map((each) => [each.name, each.description]));
  expect(described.get("linear_acme__list_issues")).toBe(
    "[Linear · account agora-bot@acme.test · shared] List issues in the user's Linear workspace (the operation list_issues of the Tool Linear).",
  );
  expect(described.get("linear_parygon__list_issues")).toBe(
    "[Linear · account bot@parygon.test · shared] List issues in the user's Linear workspace (the operation list_issues of the Tool Linear).",
  );
  const prompt = runtime.calls[0]?.systemPrompt ?? "";
  expect(prompt).toContain("- linear_acme: Linear, account agora-bot@acme.test, shared");
  expect(prompt).toContain("- linear_parygon: Linear, account bot@parygon.test, shared");
});

// fails if (P8): retiring a Tool renames the actions of another Tool of the same service, or gives its prefix to a
// Tool created after, so an old name in a transcript, a memory or a resumed run changes account
it("retiring the first of two Linear Tools renames nothing, and a Tool created after never takes its prefix", async () => {
  const { deps, linear } = await withLinear();
  let [first, second] = ["", ""];
  const { owner, roomId, agentId, runId } = await runWithTools(deps, async (auth) => {
    first = await workspaceLinear(deps, auth, linear);
    second = await workspaceLinear(deps, auth, linear);
    return [first, second];
  });
  const runtime = new FakeAgentRuntime().willReply("Open.").willReply("Open.");

  await generate(deps, runtime, owner, runId);
  const retired = await retireTool(deps, owner, { toolId: first });
  if (!retired.ok) throw new Error(retired.error.code);
  const third = await workspaceLinear(deps, owner, linear);
  await giveAtlasTools(deps, owner, agentId, [second, third]);
  await generate(deps, runtime, owner, await runOf(deps, owner, roomId, agentId));

  expect(runtime.toolsOffered[1]?.filter((name) => name.includes("__")).sort()).toEqual([
    "linear_acme_2__create_issue",
    "linear_acme_2__get_issue",
    "linear_acme_2__list_issues",
    "linear_acme_3__create_issue",
    "linear_acme_3__get_issue",
    "linear_acme_3__list_issues",
  ]);
});

// fails if (P3): a long Tool name pushes the operation out of the 64 characters of an action's name
it("a Tool with a name of 80 characters keeps the operation in its actions' names", async () => {
  const { deps, linear } = await withLinear();
  const { owner, runId } = await runWithTools(deps, async (auth) => [
    await workspaceLinear(deps, auth, linear, `Linear ${"x".repeat(73)}`),
  ]);
  const runtime = new FakeAgentRuntime().willReply("Nothing.");

  await generate(deps, runtime, owner, runId);

  expect(runtime.toolsOffered).toEqual([
    [
      "linear_xxxxx_acme__create_issue",
      "linear_xxxxx_acme__get_issue",
      "linear_xxxxx_acme__list_issues",
      "wait_for_run",
    ],
  ]);
});

// fails if: a prefix is unique across workspaces instead of within one, so a workspace's names depend on another's
it("two workspaces each name their own Linear Tool with the same prefix", async () => {
  const { deps, linear } = await withLinear();
  const other = await ownerOfNewWorkspace(deps, bob);
  await workspaceLinear(deps, other.auth, linear);
  const { owner, runId } = await runWithTools(deps, async (auth) => [await workspaceLinear(deps, auth, linear)]);
  const runtime = new FakeAgentRuntime().willReply("Nothing.");

  await generate(deps, runtime, owner, runId);

  expect(runtime.toolsOffered).toEqual([[...LINEAR_OPERATIONS, "wait_for_run"]]);
});

// fails if: an operation of up to 128 characters (the contract's) is cut out of the 64 of a name or loses its own
// ending, two operations that read the same once cut or made safe share a name (a kept one ending like a hashed alias
// included), or a name depends on the others
it("operations too long or unsafe for a name get stable aliases of their own, never by order", async () => {
  const toolServer = new FakeToolServer();
  const url = "https://mcp.linear.test/mcp";
  const operation = (name: string) => ({
    name,
    description: null,
    inputSchema: { type: "object" },
    readOnlyHint: true,
  });
  toolServer.serve(url, TOKEN, [
    operation(`create_${"x".repeat(121)}`),
    operation(`create_${"x".repeat(120)}y`),
    operation("get.issue"),
    operation("get_issue"),
    operation("get_issue_e799ff"),
  ]);
  const deps = makeTestDeps({ toolServer });
  const { owner, runId } = await runWithTools(deps, async (auth) => {
    const created = await createTool(deps, auth, {
      name: "Linear",
      serverUrl: url,
      token: TOKEN,
      accountName: "agora-bot@acme.test",
      audienceCollectionId: null,
    });
    if (!created.ok) throw new Error(created.error.code);
    return [created.value.id];
  });
  const runtime = new FakeAgentRuntime().willReply("Nothing.");

  await generate(deps, runtime, owner, runId);

  expect(runtime.toolsOffered[0]?.filter((name) => name.includes("__")).sort()).toEqual([
    `linear_acme__create_${"x".repeat(18)}_c9748adfb038`,
    `linear_acme__create_${"x".repeat(18)}_e971e03b7d12`,
    "linear_acme__get_issue",
    "linear_acme__get_issue_e799ff",
    "linear_acme__get_issue_e799ff3e0989",
  ]);
});

// fails if: an operation's alias depends on the other operations the Tool offers, so updating the list renames it or
// gives its old name to another operation (two that match in 6 hex of their hash, as found in review)
it("an operation keeps its alias whatever else its Tool offers", async () => {
  const toolServer = new FakeToolServer();
  const operation = (name: string) => ({
    name,
    description: null,
    inputSchema: { type: "object" },
    readOnlyHint: true,
  });
  const [alone, together] = ["https://mcp.alone.test/mcp", "https://mcp.together.test/mcp"];
  toolServer.serve(alone, TOKEN, [operation("list_issues_by_account_and_project_status_1290")]);
  toolServer.serve(together, TOKEN, [
    operation("list_issues_by_account_and_project_status_1290"),
    operation("list_issues_by_account_and_project_status_1703"),
  ]);
  const deps = makeTestDeps({ toolServer });
  const { owner, runId } = await runWithTools(deps, async (auth) =>
    Promise.all(
      [
        ["Alone", alone],
        ["Together", together],
      ].map(async ([name = "", serverUrl = ""]) => {
        const created = await createTool(deps, auth, {
          name,
          serverUrl,
          token: TOKEN,
          accountName: "agora-bot@acme.test",
          audienceCollectionId: null,
        });
        if (!created.ok) throw new Error(created.error.code);
        return created.value.id;
      }),
    ),
  );
  const runtime = new FakeAgentRuntime().willReply("Nothing.");

  await generate(deps, runtime, owner, runId);

  expect(runtime.toolsOffered[0]?.filter((name) => name.includes("__")).sort()).toEqual([
    "alone_acme__list_issues_by_account_an_4dbbc33ce623",
    "together_acme__list_issues_by_account_an_4dbbc30a632a",
    "together_acme__list_issues_by_account_an_4dbbc33ce623",
  ]);
});
