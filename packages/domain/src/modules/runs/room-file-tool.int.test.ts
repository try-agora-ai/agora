import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { FakeAgentRuntime } from "../../testing/fakes/agent-runtime.ts";
import { mentionOf, roomWithAgent } from "../../testing/runs.ts";
import { addRoomAgent, createRoom, postMessage, uploadAttachment } from "../rooms/index.ts";
import { generateRunReply } from "./generate-run-reply.ts";
import { queueRuns } from "./queue-runs.ts";
import type { RunLimits } from "./run-budget.ts";

// Founder's request (2026-11-13): an agent reads a file sent with an older message of its Room, not only the files of
// the message that asked it, with `read_room_file`; the newest of a name, saying which one it read.

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@globex.test", name: "Bea" };
const LIMITS: RunLimits = { maxSteps: 64, maxActiveMs: 1_800_000, maxCostMicroUsd: 5_000_000 };
/** Every message fits: the file is still out of the context, since an older message only names its files. */
const LARGE_CONTEXT = 100_000;

const generate = (deps: TestDeps, agentRuntime: FakeAgentRuntime, auth: AuthContext, runId: string) =>
  generateRunReply({ ...deps, agentRuntime }, auth, {
    runId,
    contextTokens: LARGE_CONTEXT,
    runWait: { pollMs: 2_000, maxMs: 600_000 },
    searchTopK: { fallback: 8, byModel: {} },
    signal: new AbortController().signal,
    limits: LIMITS,
    spent: { steps: 0, activeMs: 0, costMicroUsd: 0 },
    onSpent: () => undefined,
    unknownUsageCalls: 0,
    onProgress: () => undefined,
  });

/** A message of `auth` in the Room with one file, whose text the Connectors give back. */
async function sendFile(deps: TestDeps, auth: AuthContext, roomId: string, name: string, content: string) {
  const sent = await uploadAttachment(deps, auth, { roomId, name, content: new TextEncoder().encode(content) });
  if (!sent.ok) throw new Error(sent.error.code);
  deps.messageAttachments.willRead(sent.value.id, { kind: "text", text: content, cut: false });
  const posted = await postMessage(deps, auth, {
    roomId,
    eventId: randomUUID(),
    text: `here is ${name}`,
    attachments: [sent.value.id],
  });
  if (!posted.ok) throw new Error(posted.error.code);
  return posted.value.event.seq;
}

/** Ada asks Atlas with no file of her own; the run it queues. */
async function ask(deps: TestDeps, auth: AuthContext, roomId: string, agentId: string, words: string) {
  const asked = await postMessage(deps, auth, {
    roomId,
    eventId: randomUUID(),
    text: words,
    ...mentionOf(words, agentId),
  });
  if (!asked.ok) throw new Error(asked.error.code);
  const [run] = await queueRuns(deps, auth, { roomId, triggerSeq: asked.value.event.seq, agentIds: [agentId] });
  if (!run) throw new Error("no run was queued");
  return run.runId;
}

// fails if: a file sent with an older message cannot be read by the agent, which then asks the person to send it again
it("an agent reads a file sent with an older message of its Room", async () => {
  const deps = makeTestDeps();
  const scene = await roomWithAgent(deps, ada, "we close the quarter today");
  const seq = await sendFile(deps, scene.owner, scene.roomId, "sales.csv", "region,revenue\nSouth,119348\n");
  const runId = await ask(deps, scene.owner, scene.roomId, scene.agentId, "@Atlas check the South total again");
  let read = "";
  const runtime = new FakeAgentRuntime().willCallTool("read_room_file", { name: "sales.csv" }, (output) => {
    read = output;
    return "The South total is 119348.";
  });

  await generate(deps, runtime, scene.owner, runId);

  expect(runtime.toolsOffered[0]).toContain("read_room_file");
  expect(read).toContain(`<file name="sales.csv" seq="${seq}"`);
  expect(read).toContain("region,revenue\nSouth,119348\n");
  // ADR-0014: the log says the tool and how it ended, never the file's name nor its content.
  const logged = deps.logger.lines.filter((line) => line.msg === "run tool called" && line.tool === "read_room_file");
  expect(logged.map((line) => line.outcome)).toEqual(["read"]);
  expect(JSON.stringify(logged)).not.toMatch(/sales\.csv|119348/);
});

// fails if: of two files of the same name the agent reads the older one, or is not told another exists to say which
// it read (founder, 2026-11-13: the newest, saying which)
it("of two files of a name the agent reads the newest and is told the other exists", async () => {
  const deps = makeTestDeps();
  const scene = await roomWithAgent(deps, ada, "we close the quarter today");
  const first = await sendFile(deps, scene.owner, scene.roomId, "sales.csv", "South,1\n");
  const newest = await sendFile(deps, scene.owner, scene.roomId, "Sales.csv", "South,2\n");
  const runId = await ask(deps, scene.owner, scene.roomId, scene.agentId, "@Atlas check the South total again");
  let read = "";
  const runtime = new FakeAgentRuntime().willCallTool("read_room_file", { name: "sales.csv" }, (output) => {
    read = output;
    return "2.";
  });

  await generate(deps, runtime, scene.owner, runId);

  expect(read).toContain(`<file name="Sales.csv" seq="${newest}"`);
  expect(read).toContain("South,2\n");
  expect(read).not.toContain("South,1");
  expect(read).toContain(`This is the newest of 2 files named "Sales.csv" (#${newest}, `);
  expect(read).toContain(`the others: #${first} (`);
  const description = runtime.toolsDescribed[0]?.find((tool) => tool.name === "read_room_file")?.description ?? "";
  expect(description).toContain(`"Sales.csv" (#${newest}, `);
  expect(description.toLowerCase().split('"sales.csv"').length).toBe(2);
});

// fails if: a file sent before the 200 newest messages with files cannot be read by its name, though the person can
// still see it in the Room (review of #1066: the description lists the newest files; a read reaches every one)
it("a file sent before the newest 200 messages with files is still read by its name", async () => {
  const deps = makeTestDeps();
  const scene = await roomWithAgent(deps, ada, "we close the quarter today");
  const seq = await sendFile(deps, scene.owner, scene.roomId, "budget.csv", "South,7\n");
  // All at once: the order of the newer files does not matter, only that they come after budget.csv.
  await Promise.all(
    Array.from({ length: 200 }, (_, index) =>
      sendFile(deps, scene.owner, scene.roomId, `note-${index}.txt`, `note ${index}`),
    ),
  );
  const runId = await ask(deps, scene.owner, scene.roomId, scene.agentId, "@Atlas read the budget again");
  let read = "";
  const runtime = new FakeAgentRuntime().willCallTool("read_room_file", { name: "budget.csv" }, (output) => {
    read = output;
    return "7.";
  });

  await generate(deps, runtime, scene.owner, runId);

  expect(runtime.toolsDescribed[0]?.find((tool) => tool.name === "read_room_file")?.description).not.toContain(
    "budget.csv",
  );
  expect(read).toContain(`<file name="budget.csv" seq="${seq}"`);
  expect(read).toContain("South,7\n");
});

// fails if: the agent reads a file of another Room of the same workspace, of another workspace, or one sent after the
// message that asked it; or is offered the tool in a Room with no file
it("only the run's Room's files up to its request are read, and a Room with none offers no tool", async () => {
  const deps = makeTestDeps();
  const scene = await roomWithAgent(deps, ada, "we close the quarter today");
  const other = await createRoom(deps, scene.owner, { name: "Other" });
  if (!other.ok) throw new Error(other.error.code);
  const added = await addRoomAgent(deps, scene.owner, {
    roomId: other.value.id,
    eventId: randomUUID(),
    agentId: scene.agentId,
  });
  if (!added.ok) throw new Error(added.error.code);
  await sendFile(deps, scene.owner, other.value.id, "other.csv", "secret of the other Room");
  const outside = await roomWithAgent(deps, bea, "Globex numbers");
  await sendFile(deps, outside.owner, outside.roomId, "globex.csv", "secret of Globex");
  const empty = await ask(deps, scene.owner, scene.roomId, scene.agentId, "@Atlas anything to read?");
  const probe = new FakeAgentRuntime().willReply("Nothing.");
  await generate(deps, probe, scene.owner, empty);
  expect(probe.toolsOffered[0]).not.toContain("read_room_file");

  await sendFile(deps, scene.owner, scene.roomId, "ours.csv", "ours");
  const runId = await ask(deps, scene.owner, scene.roomId, scene.agentId, "@Atlas read the files");
  await sendFile(deps, scene.owner, scene.roomId, "later.csv", "sent after the request");
  const reads: string[] = [];
  const runtime = new FakeAgentRuntime().willCallTools(
    ["other.csv", "globex.csv", "later.csv", "ours.csv"].map((name) => ({ tool: "read_room_file", args: { name } })),
    (outputs) => {
      reads.push(...outputs);
      return "Done.";
    },
  );

  await generate(deps, runtime, scene.owner, runId);

  expect(reads.slice(0, 3).map((read) => read.startsWith("No file of that name"))).toEqual([true, true, true]);
  expect(reads[3]).toContain("ours");
  expect(reads.join(" ")).not.toMatch(/secret of|sent after the request/);
  expect(runtime.toolsDescribed[0]?.find((tool) => tool.name === "read_room_file")?.description).toContain(
    '"ours.csv" (#',
  );
});
