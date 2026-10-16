import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { makeTestDeps } from "../../testing/deps.ts";
import { personIn } from "../../testing/people.ts";
import { ATLAS, roomWithAgent } from "../../testing/runs.ts";
import { testWorker } from "../../testing/worker.ts";
import { editAgent } from "../agents/index.ts";
import { addRoomMember, postMessage } from "../rooms/index.ts";
import { changeRunState } from "./change-run-state.ts";
import { postRunReply } from "./post-run-reply.ts";
import { queueRuns } from "./queue-runs.ts";
import { buildRunContext } from "./run-context.ts";

// #18, item 5: what a run sends to the model is the agent's instructions and the Room's messages up to the request,
// in order, each prefixed by its author's name.

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };

const LARGE_BUDGET = 100_000;

/** Ada's Room with Atlas, Bea as a member, and the messages written in order after Ada's first one. */
async function conversation(deps: TestDeps) {
  const scene = await roomWithAgent(deps, ada, "we ship on Friday");
  const member = await personIn(deps, scene.owner.workspaceId, bea, "member");
  const added = await addRoomMember(deps, scene.owner, {
    roomId: scene.roomId,
    eventId: randomUUID(),
    userId: member.auth.userId,
  });
  if (!added.ok) throw new Error(added.error.code);
  const post = async (auth: typeof scene.owner, text: string) => {
    const posted = await postMessage(deps, auth, { roomId: scene.roomId, eventId: randomUUID(), text });
    if (!posted.ok) throw new Error(posted.error.code);
    return posted.value.event.seq;
  };
  return { ...scene, bea: member.auth, post };
}

// fails if: a message written after the request reaches the model, a message loses its author, or the order changes
it("the context has the instructions and the messages up to the request, each with its author's name", async () => {
  const deps = makeTestDeps();
  const { owner, bea: beaAuth, roomId, agentId, post } = await conversation(deps);
  await post(beaAuth, "and the release notes?");
  const requestSeq = await post(owner, "@Atlas sum it up");
  await post(beaAuth, "written after the request");
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });

  const context = await buildRunContext(deps, owner, { runId: run?.runId ?? "", contextTokens: LARGE_BUDGET });

  expect(context).toEqual({
    ok: true,
    value: {
      systemPrompt: "Answer in one sentence.",
      model: "test-small",
      messages: ["[Ada]: we ship on Friday", "[Bea]: and the release notes?", "[Ada]: @Atlas sum it up"],
    },
  });
});

// fails if: the run uses the agent as it is now instead of the version it was asked with
it("the context uses the agent's version of when the run was asked for, not a later edit", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, ada);
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  const edited = await editAgent(deps, owner, agentId, { ...ATLAS, instructions: "Answer in French." });
  if (!edited.ok) throw new Error(edited.error.code);

  const context = await buildRunContext(deps, owner, { runId: run?.runId ?? "", contextTokens: LARGE_BUDGET });

  expect(context.ok && context.value.systemPrompt).toBe("Answer in one sentence.");
});

// fails if: a long conversation is sent whole, the oldest messages are kept instead of the newest, or the request is
// dropped when it alone is over the budget
it("over the budget, the newest messages that fit go, and the request always goes", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId, post } = await conversation(deps);
  await post(owner, "a".repeat(40)); // "[Ada]: " + 40 characters = 47 characters, 12 tokens at 4 a token
  await post(owner, "b".repeat(40));
  const requestSeq = await post(owner, "c".repeat(40));
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  const runId = run?.runId ?? "";

  const fitsTwo = await buildRunContext(deps, owner, { runId, contextTokens: 24 });
  const fitsNone = await buildRunContext(deps, owner, { runId, contextTokens: 1 });

  expect(fitsTwo.ok && fitsTwo.value.messages).toEqual([`[Ada]: ${"b".repeat(40)}`, `[Ada]: ${"c".repeat(40)}`]);
  expect(fitsNone.ok && fitsNone.value.messages).toEqual([`[Ada]: ${"c".repeat(40)}`]);
});

// fails if: a conversation longer than one page of the log loses its oldest messages within the budget
it("a conversation longer than a page of the log is read whole when it fits", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId, post } = await conversation(deps);
  // m1 to m119 in one statement, as appendEvent would leave them (the next seqs, and last_seq after them). Written
  // directly because 119 calls to appendEvent took this test past Vitest's limit in the full suite; what is under
  // test is reading the log in pages, not the writer. The request itself goes through postMessage.
  await testWorker().db.$client.query(
    `with page as (
       insert into room_event (id, workspace_id, room_id, seq, event_id, type, author_type, author_id, payload, created_at)
       select gen_random_uuid(), workspace_id, id, last_seq + n, gen_random_uuid(),
         'message.posted', 'user', $2, jsonb_build_object('text', 'm' || n), now()
       from room, generate_series(1, 119) as n where room.id = $1
     )
     update room set last_seq = last_seq + 119 where id = $1`,
    [roomId, owner.userId],
  );
  const requestSeq = await post(owner, "m120");
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });

  const context = await buildRunContext(deps, owner, { runId: run?.runId ?? "", contextTokens: LARGE_BUDGET });

  const messages = context.ok ? context.value.messages : [];
  expect(messages).toHaveLength(121);
  expect(messages.slice(0, 2)).toEqual(["[Ada]: we ship on Friday", "[Ada]: m1"]);
  expect(messages.at(-1)).toBe("[Ada]: m120");
});

// fails if: a run of one workspace can be read by someone acting in another
it("the context of a run of another workspace is not found", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, ada);
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  const globex = await roomWithAgent(deps, linus);

  const context = await buildRunContext(deps, globex.owner, { runId: run?.runId ?? "", contextTokens: LARGE_BUDGET });

  expect(context).toEqual({ ok: false, error: { code: "run_not_found" } });
});

// fails if: an agent's earlier reply reaches the model without its author, so the agent cannot tell what it said
it("an agent's earlier reply goes in the context under the agent's name", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId, requestSeq, post } = await conversation(deps);
  const [first] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  await changeRunState(deps, owner, { runId: first?.runId ?? "", status: "working" });
  await postRunReply(deps, owner, { runId: first?.runId ?? "", text: "Friday it is." });
  const nextSeq = await post(owner, "@Atlas and the notes?");
  const [next] = await queueRuns(deps, owner, { roomId, triggerSeq: nextSeq, agentIds: [agentId] });

  const context = await buildRunContext(deps, owner, { runId: next?.runId ?? "", contextTokens: LARGE_BUDGET });

  expect(context.ok && context.value.messages).toEqual([
    "[Ada]: we ship on Friday",
    `[${ATLAS.name}]: Friday it is.`,
    "[Ada]: @Atlas and the notes?",
  ]);
});
