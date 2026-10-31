import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterEach, expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { type FakeLinearMcpServer, startFakeLinearMcpServer } from "../../testing/fake-linear-mcp-server.ts";
import { FakeAgentRuntime } from "../../testing/fakes/agent-runtime.ts";
import { collectionInRoom } from "../../testing/library.ts";
import { roomWithAgent } from "../../testing/runs.ts";
import { giveAtlasTools, linearTool, toolServerFor } from "../../testing/tools.ts";
import { unlinkCollection } from "../library/index.ts";
import { listRoomEvents } from "../rooms/index.ts";
import { changeRunState } from "./change-run-state.ts";
import { generateRunReply } from "./generate-run-reply.ts";
import { listReplyRuns } from "./list-reply-runs.ts";
import { postRunReply } from "./post-run-reply.ts";
import { queueRuns } from "./queue-runs.ts";
import type { RunLimits } from "./run-budget.ts";

// #667: each tool call of a run is recorded, by kind, Tool, operation and how it ended, never an argument nor a result,
// and the steps of its reply list them for whoever reads the Room, a Tool only while its audience is in the Room.

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bob = { subject: "google-bob", email: "bob@globex.test", name: "Bob" };
const TOKEN = "lin_api_dedicated-account";
const LIMITS: RunLimits = { maxSteps: 64, maxActiveMs: 1_800_000, maxCostMicroUsd: 5_000_000 };
const launch = {
  name: "Launch",
  source: { name: "Acme Notion", kind: "notion" as const },
  documents: [{ documentId: "page-launch-plan", title: "Launch plan", text: "We ship on Friday." }],
};

let linear: FakeLinearMcpServer | undefined;
afterEach(async () => {
  await linear?.close();
  linear = undefined;
});

async function withLinear() {
  linear = await startFakeLinearMcpServer(TOKEN);
  return { deps: makeTestDeps({ toolServer: toolServerFor(linear) }), linear };
}

/**
 * Ada's Room with the Collection Launch, and Atlas given the Linear Tool whose audience `audience` picks: the
 * workspace, or Launch. Atlas's run searches the Library and lists the issues, then posts its reply. Returns the seq of
 * the reply.
 */
async function answeredWithTools(deps: TestDeps, server: FakeLinearMcpServer, audience: "workspace" | "launch") {
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, ada, "@Atlas what is open?");
  const { collectionId } = await collectionInRoom(deps, owner, roomId, launch);
  const toolId = await linearTool(deps, owner, server, {
    token: TOKEN,
    read: ["list_issues"],
    audienceCollectionId: audience === "launch" ? collectionId : null,
  });
  await giveAtlasTools(deps, owner, agentId, [toolId]);
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  if (!run) throw new Error("no run was queued");
  await changeRunState(deps, owner, { runId: run.runId, status: "working" });
  const runtime = new FakeAgentRuntime().willCallTools(
    [
      { tool: "search_library", args: { query: "when do we ship" } },
      { tool: "linear__list_issues", args: { team: "ENG" } },
    ],
    () => "Friday, and ENG-1 is open.",
  );
  const generated = await generateRunReply({ ...deps, agentRuntime: runtime }, owner, {
    runId: run.runId,
    contextTokens: 1000,
    runWait: { pollMs: 2_000, maxMs: 600_000 },
    searchTopK: { fallback: 8, byModel: {} },
    signal: new AbortController().signal,
    limits: LIMITS,
    spent: { steps: 0, activeMs: 0, costMicroUsd: 0 },
    onSpent: () => undefined,
    unknownUsageCalls: 0,
    onProgress: () => undefined,
  });
  if (!generated.ok || generated.value.kind !== "finished") throw new Error("the run did not finish");
  const posted = await postRunReply(deps, owner, { runId: run.runId, text: generated.value.text });
  if (!posted.ok) throw new Error(posted.error.code);
  const log = await listRoomEvents(deps, owner, { roomId, limit: 50 });
  const replySeq = log.ok ? log.value.events.find((event) => event.author.type === "agent")?.seq : undefined;
  if (replySeq === undefined) throw new Error("no reply was posted");
  return { owner, roomId, collectionId, replySeq };
}

const callsOf = async (deps: TestDeps, auth: AuthContext, roomId: string, seq: number) => {
  const read = await listReplyRuns(deps, auth, { roomId, seqs: [seq] });
  return read.ok ? read.value.map((reply) => reply.toolCalls) : read.error.code;
};

// fails if: a call of the run is not recorded, is recorded with what it was asked or answered, or out of order
it("the steps of a reply list the run's searches and Tool calls, in order, with no argument nor result", async () => {
  const { deps, linear } = await withLinear();
  const { owner, roomId, replySeq } = await answeredWithTools(deps, linear, "workspace");

  expect(await callsOf(deps, owner, roomId, replySeq)).toEqual([
    [
      { kind: "search", toolName: null, operation: null, outcome: "found" },
      { kind: "operation", toolName: "Linear", operation: "list_issues", outcome: "ok" },
    ],
  ]);
});

// fails if: a call of a Tool whose audience left the Room still shows in its steps, or the search goes with it
it("a Tool call leaves the steps once the Collection of its audience leaves the Room", async () => {
  const { deps, linear } = await withLinear();
  const { owner, roomId, collectionId, replySeq } = await answeredWithTools(deps, linear, "launch");

  const before = await callsOf(deps, owner, roomId, replySeq);
  const unlinked = await unlinkCollection(deps, owner, { roomId, eventId: randomUUID(), collectionId });
  if (!unlinked.ok) throw new Error(unlinked.error.code);
  const after = await callsOf(deps, owner, roomId, replySeq);

  expect([before, after]).toEqual([
    [
      [
        { kind: "search", toolName: null, operation: null, outcome: "found" },
        { kind: "operation", toolName: "Linear", operation: "list_issues", outcome: "ok" },
      ],
    ],
    [[{ kind: "search", toolName: null, operation: null, outcome: "found" }]],
  ]);
});

// fails if: someone of another workspace reads the calls of a run of this one
it("the calls of a run stay in its workspace", async () => {
  const { deps, linear } = await withLinear();
  const { roomId, replySeq } = await answeredWithTools(deps, linear, "workspace");
  const other = await roomWithAgent(deps, bob);

  expect(await callsOf(deps, other.owner, roomId, replySeq)).toBe("room_not_found");
});

// fails if: a database error while recording a call changes the run: the tool answers "The tool failed." or the run
// stops, instead of the Tool's result reaching the model (the record is only for the steps)
it("a call whose record fails still gives the model the Tool's result, and only ids are logged", async () => {
  const { deps, linear } = await withLinear();
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, ada, "@Atlas what is open?");
  await giveAtlasTools(deps, owner, agentId, [
    await linearTool(deps, owner, linear, { token: TOKEN, read: ["list_issues"] }),
  ]);
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  if (!run) throw new Error("no run was queued");
  await changeRunState(deps, owner, { runId: run.runId, status: "working" });
  // The test's own database refuses every record of a call, as a database error would.
  await deps.db.execute(sql`
    create function refuse_tool_call() returns trigger language plpgsql as $$
    begin raise exception 'refused for the test'; end $$;
    create trigger refuse_tool_call before insert on run_tool_call for each row execute function refuse_tool_call();
  `);
  try {
    const runtime = new FakeAgentRuntime().willCallTool("linear__list_issues", { team: "ENG" }, (output) => output);
    const generated = await generateRunReply({ ...deps, agentRuntime: runtime }, owner, {
      runId: run.runId,
      contextTokens: 1000,
      runWait: { pollMs: 2_000, maxMs: 600_000 },
      searchTopK: { fallback: 8, byModel: {} },
      signal: new AbortController().signal,
      limits: LIMITS,
      spent: { steps: 0, activeMs: 0, costMicroUsd: 0 },
      onSpent: () => undefined,
      unknownUsageCalls: 0,
      onProgress: () => undefined,
    });

    expect(generated.ok && generated.value.kind === "finished" && generated.value.text).toBe(
      '<tool_result source="tool" tool="Linear" operation="list_issues" audience="Workspace">\n' +
        '[{"id":"ENG-1","title":"Checkout fails on Safari"}]\n' +
        "</tool_result>",
    );
    expect(deps.logger.lines.filter((line) => line.msg === "run tool call not recorded")).toEqual([
      expect.objectContaining({
        level: "warn",
        runId: `run_${run.runId}`,
        kind: "operation",
        errorName: "DrizzleQueryError",
      }),
    ]);
  } finally {
    await deps.db.execute(sql`drop trigger refuse_tool_call on run_tool_call; drop function refuse_tool_call();`);
  }
});
