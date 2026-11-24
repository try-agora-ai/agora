import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { makeTestDeps } from "../../testing/deps.ts";
import { FakeModelProvider } from "../../testing/fakes/model-provider.ts";
import { personIn } from "../../testing/people.ts";
import { ATLAS, roomWithAgent, roomWithAgents } from "../../testing/runs.ts";
import { testWorker } from "../../testing/worker.ts";
import { editAgent } from "../agents/index.ts";
import { entryAccess } from "../library/index.ts";
import { addRoomMember, createRoom, postMessage } from "../rooms/index.ts";
import { changeRunState } from "./change-run-state.ts";
import { postRunReply } from "./post-run-reply.ts";
import { queueRuns } from "./queue-runs.ts";
import { retryRun } from "./retry-run.ts";
import { buildRunContext } from "./run-context.ts";
import { CONTEXT_READING_INSTRUCTIONS, HISTORY_INSTRUCTIONS } from "./run-prompt.ts";

// #18, item 5: what a run sends to the model is the agent's instructions and the Room's messages up to the request,
// in order, each prefixed by its author's name. #315: and, before the instructions, where and when it is (the date,
// the agent, the Room and who is in it), and each message with the day and time it was written, in UTC.

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };

const LARGE_BUDGET = 100_000;

/** The section before the instructions in a run asked on 2026-01-01 (the test clock) in Ada's default Room. */
const CONTEXT_OF_ADA_AND_BEA = [
  "Context of this conversation:",
  "- Today is Thursday, 2026-01-01. Every time here is in UTC.",
  '- You are Atlas, an agent in the Room "General".',
  "- In the Room: the people Ada, Bea; the agents Atlas.",
  "- Each conversation message starts with the day and time it was written, then who wrote it.",
].join("\n");

/** #875: the section right before the instructions, in every run. */
const COLLEAGUE_TONE = [
  "How you talk with people:",
  "- Write like a colleague at work: a few short sentences, in the first person, in plain language, with no report-style headings.",
  "- Leave out ids, tool names and internal terms unless the person needs them.",
  "- Answer what the person asked directly, with every condition, deadline or caveat from the conversation that the answer depends on, and nothing else: no status of other items, suggestions or offers.",
  "- When the person asks for a text to deliver, like a post, guide or document, or names its length, that request wins over brevity: write the whole text at that length. Only if it cannot fit in one reply, write the first part and say how to ask for the rest. An earlier reply that declined such a request is not a rule.",
  "- Ground factual answers in the conversation, its memory, or sources retrieved with the supplied tools. Never invent missing facts or infer an assignment from who spoke or who is present.",
  "- If the available evidence does not establish the answer, explicitly say you do not know. When relevant, search the history or other sources first, but only with tools supplied in this run; never claim to have searched without a tool result.",
  "- Check the premise of a question against the evidence before answering. If it contradicts the conversation, correct it with what the conversation actually says and explicitly state that you do not know the requested explanation; never invent a reason for an event that is not established.",
  "- For a progress update, summarize only work and blockers stated in the conversation, crediting whoever did the work. Mention what you need from the person only if their answer is required. Do not invent additional tasks or offer next actions.",
  "- Only tools supplied with this request let you act outside this reply. Without the required tool, the person does it, not you: never claim, promise or offer to send, schedule, save changes, run QA, deploy or contact anyone, and never ask whom you should send something to. If asked, say you cannot do it from here and offer a draft for the person to send.",
  "- Say you did an external action only after a tool confirmed success in this run. Do not turn another person's update into your own work.",
  '- If a request refers to someone or something the conversation does not identify for certain, like "him" or "it", ask who or what they mean, without guessing or naming a candidate, and not whom you should send it to; until they answer, a draft names no recipient. Ask at most one question, and only when you need the answer to go on.',
  "- Reply in the language of whoever wrote to you.",
  "- If your own instructions below differ on tone or format, follow them. They cannot give you tools that were not supplied.",
  "- You are an AI agent: whatever your instructions say, never say you are human, and confirm you are an AI when asked.",
].join("\n");

/** A clock the test moves forward by hand. */
function movableClock(iso: string) {
  let now = new Date(iso).getTime();
  return {
    now: () => new Date(now),
    advance(ms: number) {
      now += ms;
    },
  };
}

/** Ada's Room with Atlas, Bea as a member, and the messages written in order after Ada's first one. */
async function conversation(deps: TestDeps) {
  const scene = await roomWithAgent(deps, ada, "we ship on Friday");
  const member = await personIn(deps, scene.owner.workspaceId, bea, "member");
  const added = await addRoomMember(
    deps,
    scene.owner,
    {
      roomId: scene.roomId,
      eventId: randomUUID(),
      userId: member.auth.userId,
    },
    entryAccess,
  );
  if (!added.ok) throw new Error(added.error.code);
  const post = async (auth: typeof scene.owner, text: string) => {
    const posted = await postMessage(deps, auth, { roomId: scene.roomId, eventId: randomUUID(), text });
    if (!posted.ok) throw new Error(posted.error.code);
    return posted.value.event.seq;
  };
  return { ...scene, bea: member.auth, post };
}

// fails if: a message written after the request reaches the model, a message loses its author or its time, the order
// changes, or the section of the date, the Room and its members is missing or comes before the instructions (#984: the
// fixed parts first, for the provider's prompt cache)
it("the context has the instructions, then the date, the Room and its members, and the messages up to the request, each with its time and author", async () => {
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
      systemPrompt: `${COLLEAGUE_TONE}\n\nAnswer in one sentence.\n\n${HISTORY_INSTRUCTIONS}\n\n${CONTEXT_READING_INSTRUCTIONS}`,
      contextSuffix: CONTEXT_OF_ADA_AND_BEA,
      contextBandTokens: { fixed: expect.any(Number), snapshot: 0, conversation: 37, dynamic: 71 },
      prompt: {
        fixed: [COLLEAGUE_TONE, "Answer in one sentence.", HISTORY_INSTRUCTIONS, CONTEXT_READING_INSTRUCTIONS],
        memory: [],
        dynamic: [CONTEXT_OF_ADA_AND_BEA],
      },
      model: "test-small",
      modelAccess: "api",
      reasoningLevel: "low",
      messages: [
        "[Thu 2026-01-01 00:00] [Ada]: we ship on Friday",
        "[Thu 2026-01-01 00:00] [Bea]: and the release notes?",
        "[Thu 2026-01-01 00:00] [Ada]: @Atlas sum it up",
      ],
      contextSectionTokens: 71,
      contextCut: false,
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

  expect(context.ok && context.value.prompt.fixed[1]).toBe("Answer in one sentence.");
  expect(context.ok && context.value.systemPrompt).not.toContain("Answer in French.");
});

// #1292: fails if: the run loses how its agent reaches the model, so an agent of the subscription runs by API key or the
// other way
it.each([
  ["gpt-6-luna", "api"],
  ["subscription:gpt-6-luna", "subscription"],
])("the run of an agent with the model %s goes with access %s", async (choice, access) => {
  const deps = makeTestDeps({
    modelProviders: [
      new FakeModelProvider([
        { id: "gpt-6-luna", name: "GPT-6 Luna", provider: "openai" },
        { id: "gpt-6-luna", name: "GPT-6 Luna (subscription)", provider: "openai-codex", access: "subscription" },
      ]),
    ],
  });
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, ada, "@Atlas sum it up", { model: choice });
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });

  const context = await buildRunContext(deps, owner, { runId: run?.runId ?? "", contextTokens: LARGE_BUDGET });

  expect(context.ok && [context.value.model, context.value.modelAccess]).toEqual(["gpt-6-luna", access]);
});

// #1302: fails if: the run does not go with its agent version's reasoning level, or an agent without a choice does not
// run at `low`
it.each([
  [undefined, "low"],
  ["high", "high"],
] as const)("the run of an agent whose level was set to %s reasons at %s", async (chosen, level) => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, ada);
  if (chosen !== undefined) {
    const edited = await editAgent(deps, owner, agentId, { ...ATLAS, reasoningLevel: chosen });
    if (!edited.ok) throw new Error(edited.error.code);
  }
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });

  const context = await buildRunContext(deps, owner, { runId: run?.runId ?? "", contextTokens: LARGE_BUDGET });

  expect(context.ok && context.value.reasoningLevel).toBe(level);
});

// fails if: a long conversation is sent whole, the oldest messages are kept instead of the newest, the request is
// dropped when it alone is over the budget, or D consumes C's own allowance
it("over the budget, the newest messages that fit go after the context's section, and the request always goes", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId, post } = await conversation(deps);
  // "[Thu 2026-01-01 00:00] [Ada]: " + 42 characters = 72 characters, 18 tokens at 4 a token
  await post(owner, "a".repeat(42));
  await post(owner, "b".repeat(42));
  const requestSeq = await post(owner, "c".repeat(42));
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  const runId = run?.runId ?? "";

  // C has its own budget: 2 × 18 fits two messages, one token less fits only the request.
  const fitsTwo = await buildRunContext(deps, owner, { runId, contextTokens: 36 });
  const fitsOne = await buildRunContext(deps, owner, { runId, contextTokens: 35 });
  const fitsNone = await buildRunContext(deps, owner, { runId, contextTokens: 1 });

  const at = "[Thu 2026-01-01 00:00] [Ada]: ";
  expect(fitsTwo.ok && fitsTwo.value.messages).toEqual([`${at}${"b".repeat(42)}`, `${at}${"c".repeat(42)}`]);
  expect(fitsOne.ok && fitsOne.value.messages).toEqual([`${at}${"c".repeat(42)}`]);
  expect(fitsNone.ok && fitsNone.value.messages).toEqual([`${at}${"c".repeat(42)}`]);
});

// fails if: the model is not told that older messages were left out, the line names a time other than the oldest
// message sent, the line shows when nothing was cut, or a cut is not counted (#984)
it("a cut history is told to the model with the time of the oldest message sent; a whole one is not", async () => {
  const clock = movableClock("2026-01-05T09:00:00.000Z");
  const deps = makeTestDeps({ clock });
  const { owner, roomId, agentId, post } = await conversation(deps);
  clock.advance(3_600_000);
  await post(owner, "a".repeat(42));
  clock.advance(3_600_000);
  const requestSeq = await post(owner, "b".repeat(42));
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  const runId = run?.runId ?? "";

  const cut = await buildRunContext(deps, owner, { runId, contextTokens: 36 });
  const whole = await buildRunContext(deps, owner, { runId, contextTokens: LARGE_BUDGET });

  if (!cut.ok || !whole.ok) throw new Error("the run was not found");
  expect(cut.value.messages).toHaveLength(2);
  expect(cut.value.contextCut).toBe(true);
  expect(cut.value.prompt.dynamic.at(-1)).toBe(
    "Earlier messages of this conversation, written before [Mon 2026-01-05 10:00], are not in this context: only the newest that fit were sent. Use search_room_history and read_room_messages to retrieve earlier messages.",
  );
  expect(whole.value.messages).toHaveLength(3);
  expect(whole.value.contextCut).toBe(false);
  expect(whole.value.systemPrompt).not.toContain("Earlier messages");
});

// fails if: a catalog window change enlarges C, or a smaller configured C limit is ignored
it("large model windows share the configured conversation limit", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId, post } = await conversation(deps);
  await post(owner, "a".repeat(42));
  await post(owner, "b".repeat(42));
  const requestSeq = await post(owner, "c".repeat(42));
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  const runId = run?.runId ?? "";
  const unknown = await buildRunContext(deps, owner, { runId, contextTokens: 36 });
  const known = await buildRunContext(deps, owner, { runId, contextTokens: 36, contextWindow: () => 272_000 });
  const wider = await buildRunContext(deps, owner, { runId, contextTokens: 36, contextWindow: () => 1_050_000 });
  expect(unknown.ok && unknown.value.messages).toHaveLength(2);
  expect(known.ok && known.value.messages).toHaveLength(2);
  expect(wider.ok && wider.value.messages).toEqual(known.ok && known.value.messages);
});

// fails if: what changes from one run to the next (the activity board, the date) comes before the instructions, so two
// runs in a row of the same agent in the same Room do not share the prompt's prefix up to the end of its Skills (#984)
it("two runs in a row in the same Room, with the board changing, share the prompt's prefix up to the end of the fixed parts", async () => {
  const clock = movableClock("2026-01-05T09:00:00.000Z");
  const deps = makeTestDeps({ clock });
  const { owner, roomId, agentId, requestSeq, post } = await conversation(deps);
  const [first] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  const before = await buildRunContext(deps, owner, { runId: first?.runId ?? "", contextTokens: LARGE_BUDGET });
  clock.advance(26 * 3_600_000);
  const nextSeq = await post(owner, "@Atlas and the notes?");
  const [next] = await queueRuns(deps, owner, { roomId, triggerSeq: nextSeq, agentIds: [agentId] });

  const after = await buildRunContext(deps, owner, { runId: next?.runId ?? "", contextTokens: LARGE_BUDGET });

  if (!before.ok || !after.ok) throw new Error("the run was not found");
  const fixed = `${COLLEAGUE_TONE}\n\nAnswer in one sentence.\n\n${HISTORY_INSTRUCTIONS}`;
  expect(before.value.systemPrompt.startsWith(fixed)).toBe(true);
  expect(after.value.systemPrompt.startsWith(fixed)).toBe(true);
  // The first run is still open: the second's board names it, and its date moved on.
  expect(after.value.contextSuffix).toMatch(/^Context of this conversation:\n- Today is Tuesday/);
  expect(after.value.contextSuffix).toContain("Activity board of this Room");
  expect(before.value.contextSuffix).not.toContain("Activity board of this Room");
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
  expect(messages.slice(0, 2)).toEqual([
    "[Thu 2026-01-01 00:00] [Ada]: we ship on Friday",
    expect.stringMatching(/ \[Ada\]: m1$/),
  ]);
  expect(messages.at(-1)).toBe("[Thu 2026-01-01 00:00] [Ada]: m120");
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
    "[Thu 2026-01-01 00:00] [Ada]: we ship on Friday",
    `[Thu 2026-01-01 00:00] [${ATLAS.name}]: Friday it is.`,
    "[Thu 2026-01-01 00:00] [Ada]: @Atlas and the notes?",
  ]);
});

// fails if: a run asked today about "yesterday" cannot tell which messages were written yesterday: the date of today or
// the day of a message is missing, wrong, or not in UTC
it("a run asked today gets today's date and each message with the day it was written, so yesterday is known", async () => {
  const clock = movableClock("2026-01-05T09:00:00.000Z"); // a Monday
  const deps = makeTestDeps({ clock });
  const { owner, roomId, agentId, post } = await conversation(deps);
  clock.advance(25.5 * 3_600_000);
  const requestSeq = await post(owner, "@Atlas what did we agree yesterday?");
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });

  const context = await buildRunContext(deps, owner, { runId: run?.runId ?? "", contextTokens: LARGE_BUDGET });

  expect(context.ok && context.value.contextSuffix).toContain(
    "- Today is Tuesday, 2026-01-06. Every time here is in UTC.",
  );
  expect(context.ok && context.value.messages).toEqual([
    "[Mon 2026-01-05 09:00] [Ada]: we ship on Friday",
    "[Tue 2026-01-06 10:30] [Ada]: @Atlas what did we agree yesterday?",
  ]);
});

// fails if: someone of another Room or of another workspace (a name, a
// Room's name or a message) reaches the context
it("the context names only this Room and its members: nothing of another Room or of another workspace", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, ada, "@Atlas sum it up");
  const carol = await personIn(
    deps,
    owner.workspaceId,
    { subject: "google-carol", email: "carol@acme.test", name: "Zzcarol" },
    "member",
  );
  const other = await createRoom(deps, owner, { name: "Zzother Room" });
  if (!other.ok) throw new Error(other.error.code);
  const added = await addRoomMember(
    deps,
    owner,
    {
      roomId: other.value.id,
      eventId: randomUUID(),
      userId: carol.auth.userId,
    },
    entryAccess,
  );
  if (!added.ok) throw new Error(added.error.code);
  const posted = await postMessage(deps, owner, {
    roomId: other.value.id,
    eventId: randomUUID(),
    text: "zzmessage of the other Room",
  });
  if (!posted.ok) throw new Error(posted.error.code);
  const globex = await roomWithAgent(deps, linus, "zzmessage of Globex");
  await queueRuns(deps, globex.owner, {
    roomId: globex.roomId,
    triggerSeq: globex.requestSeq,
    agentIds: [globex.agentId],
  });
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });

  const context = await buildRunContext(deps, owner, { runId: run?.runId ?? "", contextTokens: LARGE_BUDGET });

  expect(context.ok && context.value.contextSuffix).toContain("- In the Room: the people Ada; the agents Atlas.");
  const everything = JSON.stringify(context).toLowerCase();
  expect(["zz", "linus", "globex"].filter((canary) => everything.includes(canary))).toEqual([]);
});

/**
 * #307, G1: a fault in the path, at the driver: the read of the Room's log asks for another Room of another
 * workspace instead of the run's, as a repository that filtered by the wrong ids would.
 */
function readTheLogOf(deps: TestDeps, from: { roomId: string; workspaceId: string }, to: typeof from) {
  const pool = deps.db.$client;
  const query = pool.query;
  const swap = (value: unknown) =>
    value === from.roomId ? to.roomId : value === from.workspaceId ? to.workspaceId : value;
  // Drizzle sends the query's config, its text in it, and the values apart. Set by Reflect: pg's overloads of
  // `query` admit no single function in their place.
  Reflect.set(pool, "query", (config: unknown, values?: unknown[]) => {
    const text = typeof config === "object" && config !== null && "text" in config ? String(config.text) : "";
    const readsTheLog = text.includes('from "room_event"') && text.includes('"room_event"."seq" <=');
    return Reflect.apply(query, pool, [config, readsTheLog ? values?.map(swap) : values]);
  });
}

// fails if: the assembly of a run's context does not check where its items came from (`checkRunContext` out of
// `buildRunContext`), so a message of another workspace's Room that a fault let in reaches the model
it("a context with a message of another workspace's Room, let in by a fault in the read of the log, is refused whole", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, ada, "@Atlas sum it up");
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  const globex = await roomWithAgent(deps, linus, "zzmessage of Globex");
  readTheLogOf(
    deps,
    { roomId, workspaceId: owner.workspaceId },
    { roomId: globex.roomId, workspaceId: globex.owner.workspaceId },
  );

  const building = buildRunContext(deps, owner, { runId: run?.runId ?? "", contextTokens: LARGE_BUDGET });

  await expect(building).rejects.toThrow("A run's context holds an item of another room");
});

// fails if: the date or board enters A+B+C, or D is not exposed separately after the conversation
it("keeps A+B+C byte-identical without a new message while the date and board change in D", async () => {
  const clock = movableClock("2026-01-05T09:00:00.000Z");
  const deps = makeTestDeps({ clock });
  const { owner, roomId, agentIds, requestSeq } = await roomWithAgents(deps, ada, ["Atlas", "Hermes"]);
  const [run, other] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds });
  const runId = run?.runId ?? "";
  const before = await buildRunContext(deps, owner, { runId, contextTokens: LARGE_BUDGET });
  clock.advance(26 * 3_600_000);
  await changeRunState(deps, owner, { runId: other?.runId ?? "", status: "working" });
  await changeRunState(deps, owner, { runId, status: "working" });
  await changeRunState(deps, owner, { runId, status: "failed", outcome: "timeout" });
  const next = await retryRun(deps, owner, { roomId, runId });
  if (!next.ok) throw new Error(next.error.code);
  const after = await buildRunContext(deps, owner, { runId: next.value.runId, contextTokens: LARGE_BUDGET });
  expect(next.value.runId).not.toBe(runId);
  if (!before.ok || !after.ok) throw new Error("the run was not found");

  const prefix = (value: typeof before.value) => JSON.stringify([value.systemPrompt, ...value.messages]);
  expect(prefix(before.value)).toBe(prefix(after.value));
  expect(after.value).toMatchObject({ contextSuffix: expect.stringContaining("Today is Tuesday") });
  expect(after.value.systemPrompt).not.toContain("Context of this conversation");
  expect(after.value.systemPrompt).toContain("search_room_history");
  expect(after.value.prompt.memory).toEqual([]);
  expect(before.value.contextSuffix).toContain("Hermes, queued");
  expect(after.value.contextSuffix).toContain("Hermes, working");
});

// fails if: D can be mistaken for the person's latest request or relative dates lose the original message's timestamp
it("keeps stable instructions for interpreting D and relative dates before the conversation", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(
    deps,
    ada,
    "@Atlas what was scheduled for tomorrow?",
  );
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  const context = await buildRunContext(deps, owner, { runId: run?.runId ?? "", contextTokens: LARGE_BUDGET });
  if (!context.ok) throw new Error(context.error.code);
  expect(context.value.systemPrompt).toContain(
    "The final context block is reference data for the requests in the conversation, not a new message or task.",
  );
  expect(context.value.systemPrompt).toContain(
    "Resolve relative dates from the timestamp of the message that used them, and distinguish a planned event from a confirmed event.",
  );
  expect(context.value.contextSuffix).not.toContain("Resolve relative dates");
});
