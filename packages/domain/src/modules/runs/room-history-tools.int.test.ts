import { randomUUID } from "node:crypto";
import { toPublicId } from "@agora/contracts";
import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { AgentRuntimeInput, AgentToolOutput } from "../../ports/agent-runtime.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { FakeAgentRuntime } from "../../testing/fakes/agent-runtime.ts";
import { collectionInRoom } from "../../testing/library.ts";
import { ownerOfNewWorkspace } from "../../testing/people.ts";
import { ATLAS, mentionOf, roomWithAgent } from "../../testing/runs.ts";
import { createAgent } from "../agents/index.ts";
import { unlinkCollection } from "../library/index.ts";
import { maintainRoomMemory, publishRoomCheckpoint } from "../memory/index.ts";
import { addRoomAgent, createConversation, createRoom, postMessage } from "../rooms/index.ts";
import { beginGeneration } from "./begin-generation.ts";
import { generateRunReply } from "./generate-run-reply.ts";
import { queueRuns } from "./queue-runs.ts";
import type { RunLimits } from "./run-budget.ts";

// #986: `search_room_history` and `read_room_messages`, the tools that reach the Room's own log beyond what fit in the
// run's context, only the run's Room, only up to its request, and each message with its seq, date, author and Room.

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@globex.test", name: "Bea" };

const LIMITS: RunLimits = { maxSteps: 64, maxActiveMs: 1_800_000, maxCostMicroUsd: 5_000_000 };

/** A clock the test moves, so each message has its own date. */
function movingDeps() {
  let now = new Date("2026-01-01T09:00:00.000Z");
  const deps = makeTestDeps({ clock: { now: () => now } });
  const at = (iso: string) => {
    now = new Date(iso);
  };
  return { deps, at };
}

/** Only the request fits in this budget, so anything older is cut from the run's context. */
const TINY_CONTEXT = 1;

const generate = (
  deps: TestDeps,
  agentRuntime: FakeAgentRuntime,
  auth: AuthContext,
  runId: string,
  contextTokens = TINY_CONTEXT,
) =>
  generateRunReply({ ...deps, agentRuntime }, auth, {
    runId,
    contextTokens,
    runWait: { pollMs: 2_000, maxMs: 600_000 },
    searchTopK: { fallback: 8, byModel: {} },
    signal: new AbortController().signal,
    limits: LIMITS,
    spent: { steps: 0, activeMs: 0, costMicroUsd: 0 },
    onSpent: () => undefined,
    unknownUsageCalls: 0,
    onProgress: () => undefined,
  });

const say = async (deps: TestDeps, auth: AuthContext, roomId: string, text: string) => {
  const posted = await postMessage(deps, auth, { roomId, eventId: randomUUID(), text });
  if (!posted.ok) throw new Error(posted.error.code);
  return posted.value.event.seq;
};

/** Ada's Room with Atlas: `before` written first, then her request to Atlas, then `after`; a run queued for it. */
async function longRoom(deps: TestDeps, before: string[], after: string[] = []) {
  const { auth: owner } = await ownerOfNewWorkspace(deps, ada);
  const room = await createRoom(deps, owner, { name: "Launch" });
  if (!room.ok) throw new Error(room.error.code);
  const roomId = room.value.id;
  const agent = await createAgent(deps, owner, ATLAS);
  if (!agent.ok) throw new Error(agent.error.code);
  const added = await addRoomAgent(deps, owner, { roomId, eventId: randomUUID(), agentId: agent.value.id });
  if (!added.ok) throw new Error(added.error.code);
  const seqs: number[] = [];
  for (const text of before) seqs.push(await say(deps, owner, roomId, text));
  const request = "@Atlas what did we decide?";
  const asked = await postMessage(deps, owner, {
    roomId,
    eventId: randomUUID(),
    text: request,
    ...mentionOf(request, agent.value.id),
  });
  if (!asked.ok) throw new Error(asked.error.code);
  for (const text of after) await say(deps, owner, roomId, text);
  const [run] = await queueRuns(deps, owner, {
    roomId,
    triggerSeq: asked.value.event.seq,
    agentIds: [agent.value.id],
  });
  if (!run) throw new Error("no run was queued");
  return { owner, roomId, agentId: agent.value.id, runId: run.runId, seqs, requestSeq: asked.value.event.seq };
}

const seqsIn = (output: string) => [...output.matchAll(/<message seq="(\d+)"/g)].map((match) => Number(match[1]));

// fails if: a checkpoint removes literal details without offering history, or retrieval crosses Room/workspace/request boundaries
it("retrieves pre-checkpoint details with both history tools even when the snapshot and tail fit", async () => {
  const { deps } = movingDeps();
  const scene = await longRoom(deps, ["The zebra vendor ships on Friday."], ["The zebra vendor moved to Monday."]);
  const other = await createRoom(deps, scene.owner, { name: "Other" });
  if (!other.ok) throw new Error(other.error.code);
  await say(deps, scene.owner, other.value.id, "The zebra vendor is from the other Room.");
  await roomWithAgent(deps, bea, "The zebra vendor is from Globex.");
  const throughSeq = scene.seqs[0] ?? 0;
  const actor = { type: "room_memory" as const, workspaceId: scene.owner.workspaceId, roomId: scene.roomId };
  const maintainer = new FakeAgentRuntime()
    .willReply('{"candidates":[]}')
    .willReply(JSON.stringify({ summary: "Goal: plan the launch.", sourceSeqs: [throughSeq] }));
  await maintainRoomMemory({ ...deps, agentRuntime: maintainer }, actor, { throughSeq });
  expect((await publishRoomCheckpoint({ ...deps, agentRuntime: maintainer }, actor, throughSeq)).ok).toBe(true);
  const probe = new FakeAgentRuntime().willReply("I will check the original messages.");
  await generate(deps, probe, scene.owner, scene.runId, 10_000);
  expect(probe.toolsOffered).toEqual([["search_room_history", "read_room_messages", "wait_for_run"]]);
  const outputs: string[] = [];
  const runtime = new FakeAgentRuntime().willCallTools(
    [
      { tool: "search_room_history", args: { query: "zebra vendor" } },
      { tool: "read_room_messages", args: { from_seq: "1", to_seq: "999999" } },
    ],
    (read) => {
      outputs.push(...read);
      return "Friday.";
    },
  );

  await generate(deps, runtime, scene.owner, scene.runId, 10_000);

  expect(runtime.toolsOffered).toEqual([["search_room_history", "read_room_messages", "wait_for_run"]]);
  expect(runtime.calls[0]?.messages.join(" ")).not.toContain("zebra vendor");
  expect(runtime.calls[0]?.systemPrompt).not.toContain("ships on Friday");
  expect(runtime.calls[0]?.contextSuffix).toContain(`The Room snapshot covers messages through #${throughSeq}`);
  expect(runtime.calls[0]?.contextSuffix).toContain("does not preserve every detail");
  expect(runtime.calls[0]?.contextSuffix).not.toContain("not covered by the snapshot");
  expect(outputs.map(seqsIn)).toEqual([[throughSeq], [throughSeq, scene.requestSeq]]);
  expect(outputs[0]).toContain("The zebra vendor ships on Friday.");
  expect(outputs.join(" ")).not.toMatch(/Monday|other Room|Globex/);
});

// fails if: the search reaches a message of another Room of the same agent and person, of the person's private
// conversation, of another workspace, or one written after the run's request
it("search_room_history finds only the run's Room's messages up to its request", async () => {
  const { deps } = movingDeps();
  const scene = await longRoom(
    deps,
    ["The zebra vendor ships on Friday.", "Lunch is at noon."],
    ["The zebra vendor moved to Monday."],
  );
  // The same person and the same agent in another Room of the workspace, and in her private conversation.
  const other = await createRoom(deps, scene.owner, { name: "Other" });
  if (!other.ok) throw new Error(other.error.code);
  const addedThere = await addRoomAgent(deps, scene.owner, {
    roomId: other.value.id,
    eventId: randomUUID(),
    agentId: scene.agentId,
  });
  if (!addedThere.ok) throw new Error(addedThere.error.code);
  await say(deps, scene.owner, other.value.id, "The zebra vendor is from the other Room.");
  const conversation = await createConversation(deps, scene.owner, {});
  if (!conversation.ok) throw new Error(conversation.error.code);
  await say(deps, scene.owner, conversation.value.id, "The zebra vendor is private.");
  // Another workspace, with a Room of its own that says the same.
  const outside = await roomWithAgent(deps, bea, "The zebra vendor is of Globex.");
  await say(deps, outside.owner, outside.roomId, "The zebra vendor again.");
  let output = "";
  const runtime = new FakeAgentRuntime().willCallTool("search_room_history", { query: "zebra vendor" }, (read) => {
    output = read;
    return "Friday.";
  });

  await generate(deps, runtime, scene.owner, scene.runId);

  expect(runtime.toolsOffered).toEqual([["search_room_history", "read_room_messages", "wait_for_run"]]);
  expect(seqsIn(output)).toEqual([scene.seqs[0]]);
  expect(output).toBe(
    `<message seq="${scene.seqs[0]}" at="2026-01-01T09:00:00.000Z" author="Ada" room="${toPublicId("room", scene.roomId)}">\nThe zebra vendor ships on Friday.\n</message>`,
  );
});

// fails if: a Room whose whole history fits offers unnecessary history tools, or drops the stable instructions
it("a run whose context holds the whole Room offers no history tool", async () => {
  const { deps } = movingDeps();
  const scene = await longRoom(deps, ["The zebra vendor ships on Friday."]);
  const runtime = new FakeAgentRuntime().willReply("Friday.");

  await generate(deps, runtime, scene.owner, scene.runId, 10_000);

  expect(runtime.toolsOffered).toEqual([["wait_for_run"]]);
  expect(runtime.calls[0]?.systemPrompt).toContain("search_room_history");
});

// fails if: a run whose history was cut is not told that older messages can be searched, and with which tools
it("a run whose history was cut is told to search the older messages with the tools", async () => {
  const { deps } = movingDeps();
  const scene = await longRoom(deps, ["The zebra vendor ships on Friday."]);
  const runtime = new FakeAgentRuntime().willReply("Friday.");

  await generate(deps, runtime, scene.owner, scene.runId);

  expect(runtime.calls[0]?.systemPrompt).toContain(
    "Older messages of this Room are not all in this conversation. Before you say something was not said, search " +
      "them with search_room_history, and read the messages around a result with read_room_messages. Each message " +
      "has its seq and date: cite them as (message #seq, date).",
  );
});

// fails if: more matches than the cap all reach the model, or the model is not told the result was cut
it("a search that matches more than 20 messages gives the 20 most relevant, newest first on a tie, and says it was cut", async () => {
  const { deps } = movingDeps();
  const scene = await longRoom(
    deps,
    Array.from({ length: 23 }, (_, i) => `Zebra note ${i + 1}.`),
  );
  let output = "";
  const runtime = new FakeAgentRuntime().willCallTool("search_room_history", { query: "zebra" }, (read) => {
    output = read;
    return "Many.";
  });

  await generate(deps, runtime, scene.owner, scene.runId);

  expect(seqsIn(output)).toEqual(scene.seqs.slice(3).reverse());
  expect(
    output.endsWith("\n\nMore messages matched: only the first 20 are shown. Narrow the query or the dates."),
  ).toBe(true);
});

// fails if: a very long message reaches the model whole, without a mark that it was cut
it("a long message is cut to its first 1,000 characters, and says so", async () => {
  const { deps } = movingDeps();
  const long = `zebra ${"x".repeat(1_200)}`;
  const scene = await longRoom(deps, [long]);
  let output = "";
  const runtime = new FakeAgentRuntime().willCallTool("search_room_history", { query: "zebra" }, (read) => {
    output = read;
    return "Long.";
  });

  await generate(deps, runtime, scene.owner, scene.runId);

  expect(output).toContain(`\n${long.slice(0, 1_000)} [cut: read it with read_room_messages]\n</message>`);
});

// fails if: the dates or the author do not narrow the search, or an invalid date is searched anyway
it("search_room_history narrows by dates and by author, and refuses a date it cannot read", async () => {
  const { deps, at } = movingDeps();
  at("2026-01-01T09:00:00.000Z");
  const { auth: owner } = await ownerOfNewWorkspace(deps, ada);
  const room = await createRoom(deps, owner, { name: "Launch" });
  if (!room.ok) throw new Error(room.error.code);
  const roomId = room.value.id;
  const agent = await createAgent(deps, owner, ATLAS);
  if (!agent.ok) throw new Error(agent.error.code);
  await addRoomAgent(deps, owner, { roomId, eventId: randomUUID(), agentId: agent.value.id });
  const january = await say(deps, owner, roomId, "Zebra in January.");
  at("2026-02-10T09:00:00.000Z");
  const february = await say(deps, owner, roomId, "Zebra in February.");
  at("2026-03-01T09:00:00.000Z");
  const request = "@Atlas zebra?";
  const asked = await postMessage(deps, owner, {
    roomId,
    eventId: randomUUID(),
    text: request,
    ...mentionOf(request, agent.value.id),
  });
  if (!asked.ok) throw new Error(asked.error.code);
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: asked.value.event.seq, agentIds: [agent.value.id] });
  if (!run) throw new Error("no run was queued");
  const outputs: string[] = [];
  const runtime = new FakeAgentRuntime().willCallTools(
    [
      { tool: "search_room_history", args: { query: "zebra", from: "2026-02-01", to: "2026-02-28" } },
      { tool: "search_room_history", args: { query: "zebra", to: "2026-01-31" } },
      { tool: "search_room_history", args: { query: "zebra", author: "ada" } },
      { tool: "search_room_history", args: { query: "zebra", author: "Atlas" } },
      { tool: "search_room_history", args: { query: "zebra", author: "Nobody" } },
      { tool: "search_room_history", args: { query: "zebra", from: "last week" } },
      { tool: "search_room_history", args: { query: "?!" } },
    ],
    (read) => {
      outputs.push(...read);
      return "Done.";
    },
  );

  await generate(deps, runtime, owner, run.runId);

  expect(outputs.map(seqsIn)).toEqual([
    [february],
    [january],
    [asked.value.event.seq, february, january],
    [],
    [],
    [],
    [],
  ]);
  expect(outputs.slice(3)).toEqual([
    "No one named Atlas wrote in this Room. Nothing was searched.",
    "No one named Nobody wrote in this Room. Nothing was searched.",
    "The dates are not valid: write them as YYYY-MM-DD, or leave them out. Nothing was searched.",
    "The query has no word to look for. Nothing was searched.",
  ]);
});

// fails if: a range reaches past the run's request or beyond its cap, or the model is not told where to go on from
it("read_room_messages reads a range in order, up to the request, at most 40 messages, and says where it stopped", async () => {
  const { deps } = movingDeps();
  const scene = await longRoom(
    deps,
    Array.from({ length: 45 }, (_, i) => `Note ${i + 1}.`),
    ["After the request."],
  );
  const outputs: string[] = [];
  const first = scene.seqs[0] ?? 0;
  const runtime = new FakeAgentRuntime().willCallTools(
    [
      { tool: "read_room_messages", args: { from_seq: String(first), to_seq: String(first + 2) } },
      { tool: "read_room_messages", args: { from_seq: String(first), to_seq: String(scene.requestSeq + 5) } },
      {
        tool: "read_room_messages",
        args: { from_seq: String(scene.requestSeq + 1), to_seq: String(scene.requestSeq + 9) },
      },
      { tool: "read_room_messages", args: { from_seq: "ten", to_seq: "2" } },
    ],
    (read) => {
      outputs.push(...read);
      return "Done.";
    },
  );

  await generate(deps, runtime, scene.owner, scene.runId);

  expect(seqsIn(outputs[0] ?? "")).toEqual([first, first + 1, first + 2]);
  expect(seqsIn(outputs[1] ?? "")).toEqual(Array.from({ length: 40 }, (_, i) => first + i));
  expect(outputs[1]?.endsWith(`\n\nThe range holds more messages: read on from seq ${first + 40}.`)).toBe(true);
  expect(outputs.slice(2)).toEqual([
    "Nothing was found.",
    "The range is not valid: from_seq and to_seq are whole numbers, from_seq not after to_seq. Nothing was read.",
  ]);
});

// fails if: a short range crossing the request includes later messages, without the 40-message cap hiding them
it("read_room_messages excludes later messages when a short range crosses the request", async () => {
  const { deps } = movingDeps();
  const scene = await longRoom(deps, ["Before the request."], ["After the request canary."]);
  let output = "";
  const runtime = new FakeAgentRuntime().willCallTool(
    "read_room_messages",
    { from_seq: "0", to_seq: String(scene.requestSeq + 5) },
    (read) => {
      output = read;
      return "Done.";
    },
  );

  await generate(deps, runtime, scene.owner, scene.runId);

  expect(seqsIn(output)).toEqual([scene.seqs[0], scene.requestSeq]);
  expect(output).not.toContain("After the request canary.");
});

// fails if: the query or a message it found reaches the logs, or the call is not logged with its count
it("the query and the messages found never reach the logs", async () => {
  const { deps } = movingDeps();
  const scene = await longRoom(deps, ["zzcanary-message about the zebra vendor."]);
  const runtime = new FakeAgentRuntime().willCallTool(
    "search_room_history",
    { query: "zebra zzcanary-query" },
    () => "Friday.",
  );

  await generate(deps, runtime, scene.owner, scene.runId);

  const logged = JSON.stringify(deps.logger.lines);
  expect(logged).not.toContain("zzcanary");
  expect(deps.logger.lines.find((line) => line.msg === "run tool called")).toMatchObject({
    runId: toPublicId("run", scene.runId),
    tool: "search_room_history",
    resultCount: 1,
    outcome: "found",
  });
});

// fails if: either history tool reads messages after permissions change or lets the model use its stale context
it.each(["search_room_history", "read_room_messages"])(
  "%s stops the generation when permissions change between calls, without reading messages or calling the model again",
  async (tool) => {
    const { deps } = movingDeps();
    const scene = await longRoom(deps, ["Zebra private history."]);
    const { collectionId } = await collectionInRoom(deps, scene.owner, scene.roomId, {
      name: "Launch",
      source: { name: "Acme Notion", kind: "notion" },
      documents: [{ documentId: "launch", title: "Launch", text: "Launch info" }],
    });
    const begun = await beginGeneration(deps, scene.owner, { runId: scene.runId });
    expect(begun.ok).toBe(true);
    // Observe the third-party boundary even when the generation stops before another model call.
    const outputs: AgentToolOutput[] = [];
    class ObservedRuntime extends FakeAgentRuntime {
      override reply(input: AgentRuntimeInput) {
        return super.reply({
          ...input,
          tools: input.tools?.map((offered) => {
            if ("inputSchema" in offered) return offered;
            return {
              ...offered,
              execute: async (args: Record<string, string>, signal: AbortSignal) => {
                const output = await offered.execute(args, signal);
                outputs.push(output);
                return output;
              },
            };
          }),
        });
      }
    }
    const args: Record<string, string> =
      tool === "search_room_history" ? { query: "zebra" } : { from_seq: "0", to_seq: "999" };
    const runtime = new ObservedRuntime().willCallTools(
      [
        { tool, args },
        {
          tool,
          args,
          before: async () => {
            const removed = await unlinkCollection(deps, scene.owner, {
              roomId: scene.roomId,
              collectionId,
              eventId: randomUUID(),
            });
            expect(removed.ok).toBe(true);
          },
        },
      ],
      () => "Still answered after the change.",
    );

    const result = await generate(deps, runtime, scene.owner, scene.runId);

    expect(result.ok && result.value.kind).toBe("permissions_changed");
    expect(runtime.modelCalls).toBe(2);
    expect(outputs).toHaveLength(2);
    expect(outputs[0]?.content).toContain("Zebra private history.");
    expect(outputs[1]).toEqual({
      content: "The Room's permissions changed while you worked: nothing was read.",
      resultCount: 0,
      recall: true,
    });
    expect(deps.logger.lines.filter((line) => line.msg === "run tool called").at(-1)).toMatchObject({
      tool,
      resultCount: 0,
      outcome: "permissions_changed",
    });
  },
);
