import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { makeTestDeps } from "../../testing/deps.ts";
import { FakeAgentRuntime } from "../../testing/fakes/agent-runtime.ts";
import { personIn } from "../../testing/people.ts";
import { ATLAS, mentionOf, roomWithAgent, roomWithAgents } from "../../testing/runs.ts";
import { editAgent } from "../agents/index.ts";
import { entryAccess } from "../library/index.ts";
import {
  addRoomAgent,
  addRoomMember,
  createRoom,
  postMessage,
  removeRoomAgent,
  removeRoomMember,
  renameRoom,
  uploadAttachment,
} from "../rooms/index.ts";
import { changeRunState } from "./change-run-state.ts";
import { generateRunReply } from "./generate-run-reply.ts";
import { listWorkspaceRuns } from "./list-workspace-runs.ts";
import { queueRuns } from "./queue-runs.ts";
import { retryRun } from "./retry-run.ts";
import { CONTEXT_READING_INSTRUCTIONS, HISTORY_INSTRUCTIONS } from "./run-prompt.ts";
import { WAIT_INSTRUCTIONS } from "./wait-for-run.ts";

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };

/** A run's starting limits (#20), with nothing spent yet; what it spends is not followed here. */
const budget = {
  limits: { maxSteps: 64, maxActiveMs: 1_800_000, maxCostMicroUsd: 5_000_000 },
  spent: { steps: 0, activeMs: 0, costMicroUsd: 0 },
  onSpent: () => undefined,
  unknownUsageCalls: 0,
  onProgress: () => undefined,
};

// fails if: the model does not get the run's context, the reply does not come back whole, or its text is logged; #984:
// a part that changes with each run (the section) comes before the fixed ones (tone, instructions, social closure)
it("the agent runtime gets the run's context, and the reply comes back with its usage; only ids and usage are logged", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, ada, "@Atlas the secret is 42");
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  const agentRuntime = new FakeAgentRuntime().willReply("A reply nobody may log", {
    inputTokens: 30,
    outputTokens: 12,
    totalTokens: 42,
    costUsd: 0.0001,
  });

  const reply = await generateRunReply({ ...deps, agentRuntime }, owner, {
    runId: run?.runId ?? "",
    contextTokens: 1000,
    runWait: { pollMs: 2_000, maxMs: 600_000 },
    searchTopK: { fallback: 8, byModel: {} },
    signal: new AbortController().signal,
    ...budget,
  });

  expect(agentRuntime.calls).toEqual([
    {
      workspaceId: owner.workspaceId,
      systemPrompt: [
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
        "",
        "Answer in one sentence.",
        "",
        HISTORY_INSTRUCTIONS,
        "",
        CONTEXT_READING_INSTRUCTIONS,
        "",
        WAIT_INSTRUCTIONS,
        "",
        "For social closure only (thanks, greetings, congratulations or goodbye), you may replace your entire reply with exactly one of 👍 🙏 🎉 👋. It becomes a reaction to the message that requested this run, not a message. Do not use this for a task, a substantive question, or anything needing an answer. Never use a reaction after your own question or while an approval is pending. Otherwise answer normally. Reactions never call another agent.",
      ].join("\n"),
      contextSuffix: [
        "Context of this conversation:",
        "- Today is Thursday, 2026-01-01. Every time here is in UTC.",
        '- You are Atlas, an agent in the Room "General".',
        "- In the Room: the people Ada; the agents Atlas.",
        "- Each conversation message starts with the day and time it was written, then who wrote it.",
      ].join("\n"),
      model: "test-small",
      modelAccess: "api",
      reasoningLevel: "low",
      messages: ["[Thu 2026-01-01 00:00] [Ada]: @Atlas the secret is 42"],
      contextSectionTokens: 70,
      contextBandTokens: { fixed: expect.any(Number), snapshot: 0, conversation: 14, dynamic: 70 },
      contextCut: false,
      sessionId: expect.stringMatching(/^[\w-]{43}$/),
    },
  ]);
  expect(reply).toEqual({
    ok: true,
    value: {
      kind: "finished",
      text: "A reply nobody may log",
      usage: {
        inputTokens: 30,
        outputTokens: 12,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        totalTokens: 42,
        costUsd: 0.0001,
      },
      spent: { steps: 1, activeMs: 0, costMicroUsd: 100 },
    },
  });
  const logged = JSON.stringify(deps.logger.lines);
  expect(logged).not.toContain("nobody may log");
  expect(logged).not.toContain("secret is 42");
  expect(deps.logger.lines.find((line) => line.msg === "run reply generated")).toMatchObject({
    runId: `run_${run?.runId}`,
    model: "test-small",
    totalTokens: 42,
    costUsd: 0.0001,
  });
});

// fails if: the run does not keep the path its calls took to the model, so a run by the workspace's subscription
// reads as one by Agora's key; or a run that never called the model gets a path (#1313)
it("a run keeps the path its calls took to the model: by Agora's key or by the subscription", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, ada, "@Atlas sum it up");
  const seqs = [requestSeq];
  for (const text of ["@Atlas and again", "@Atlas once more"]) {
    const later = await postMessage(deps, owner, { roomId, eventId: randomUUID(), text });
    if (!later.ok) throw new Error(later.error.code);
    seqs.push(later.value.event.seq);
  }
  const runs: Awaited<ReturnType<typeof queueRuns>> = [];
  for (const triggerSeq of seqs)
    runs.push(...(await queueRuns(deps, owner, { roomId, triggerSeq, agentIds: [agentId] })));
  const generate = (runId: string, agentRuntime: FakeAgentRuntime) =>
    generateRunReply({ ...deps, agentRuntime }, owner, {
      runId,
      contextTokens: 1000,
      runWait: { pollMs: 2_000, maxMs: 600_000 },
      searchTopK: { fallback: 8, byModel: {} },
      signal: new AbortController().signal,
      ...budget,
    });

  await generate(
    runs[0]?.runId ?? "",
    new FakeAgentRuntime().willReply("By key.", { costUsd: 0.001, billingPath: "api" }),
  );
  await generate(
    runs[1]?.runId ?? "",
    new FakeAgentRuntime().willReply("By subscription.", { costUsd: 0.001, billingPath: "subscription" }),
  );

  const page = await listWorkspaceRuns(deps, owner, { limit: 10 });
  if (!page.ok) throw new Error(page.error.code);
  const pathOf = (index: number) => page.value.runs.find((each) => each.id === runs[index]?.runId)?.billingPath;
  expect([pathOf(0), pathOf(1), pathOf(2)]).toEqual(["api", "subscription", null]);
});

// fails if: the text a steered call wrote is lost without a log line when the reply stops at a limit, or the line
// carries the text instead of its size (#1121, ADR-0014)
it("a reply that drops what a steered call wrote logs the run and the size of that text, never the text", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, ada);
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  const agentRuntime = new FakeAgentRuntime().willDropSteeredText(15);

  const reply = await generateRunReply({ ...deps, agentRuntime }, owner, {
    runId: run?.runId ?? "",
    contextTokens: 1000,
    runWait: { pollMs: 2_000, maxMs: 600_000 },
    searchTopK: { fallback: 8, byModel: {} },
    signal: new AbortController().signal,
    ...budget,
    limits: { ...budget.limits, maxSteps: 1 },
  });

  expect(reply.ok && reply.value.kind).toBe("limit_reached");
  expect(deps.logger.lines.filter((line) => line.msg === "run step text not posted")).toEqual([
    expect.objectContaining({
      runId: `run_${run?.runId}`,
      roomId: `room_${roomId}`,
      agentId: `agent_${agentId}`,
      characters: 15,
    }),
  ]);
});

// fails if: a finished reply the run does not post because its last call passed a limit is dropped without a log
// line, or the line carries the text instead of its size (#1121, ADR-0014)
it("a finished reply dropped for a limit its last call passed logs the run and the size of the text", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, ada);
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  const agentRuntime = new FakeAgentRuntime().willReply("A reply nobody may log", { costUsd: 0.01 });

  const reply = await generateRunReply({ ...deps, agentRuntime }, owner, {
    runId: run?.runId ?? "",
    contextTokens: 1000,
    runWait: { pollMs: 2_000, maxMs: 600_000 },
    searchTopK: { fallback: 8, byModel: {} },
    signal: new AbortController().signal,
    ...budget,
    limits: { ...budget.limits, maxCostMicroUsd: 100 },
  });

  expect(reply.ok && reply.value.kind).toBe("limit_reached");
  expect(deps.logger.lines.filter((line) => line.msg === "run step text not posted")).toEqual([
    expect.objectContaining({ runId: `run_${run?.runId}`, characters: 22 }),
  ]);
  expect(JSON.stringify(deps.logger.lines)).not.toContain("nobody may log");
});

// fails if: the model is paid to answer a person who can no longer read the Room (orchestrator's decision on #19)
it("a person removed from the Room before the model's turn gets no generation, and the run says why", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId } = await roomWithAgent(deps, ada);
  const member = await personIn(
    deps,
    owner.workspaceId,
    { subject: "google-bea", email: "bea@acme.test", name: "Bea" },
    "member",
  );
  const added = await addRoomMember(
    deps,
    owner,
    { roomId, eventId: randomUUID(), userId: member.auth.userId },
    entryAccess,
  );
  if (!added.ok) throw new Error(added.error.code);
  const asked = await postMessage(deps, member.auth, { roomId, eventId: randomUUID(), text: "@Atlas sum it up" });
  if (!asked.ok) throw new Error(asked.error.code);
  const [run] = await queueRuns(deps, member.auth, { roomId, triggerSeq: asked.value.event.seq, agentIds: [agentId] });
  const removed = await removeRoomMember(deps, owner, { roomId, eventId: randomUUID(), userId: member.auth.userId });
  if (!removed.ok) throw new Error(removed.error.code);
  const agentRuntime = new FakeAgentRuntime();

  const reply = await generateRunReply({ ...deps, agentRuntime }, member.auth, {
    runId: run?.runId ?? "",
    contextTokens: 1000,
    runWait: { pollMs: 2_000, maxMs: 600_000 },
    searchTopK: { fallback: 8, byModel: {} },
    signal: new AbortController().signal,
    ...budget,
  });

  expect(reply).toEqual({ ok: false, error: { code: "requester_lost_access" } });
  expect(agentRuntime.calls).toEqual([]);
});

// fails if: an agent taken out of the Room is still asked to generate there
it("an agent taken out of the Room before the model's turn is not called", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, ada);
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  const removed = await removeRoomAgent(deps, owner, { roomId, eventId: randomUUID(), agentId });
  if (!removed.ok) throw new Error(removed.error.code);
  const agentRuntime = new FakeAgentRuntime();

  const reply = await generateRunReply({ ...deps, agentRuntime }, owner, {
    runId: run?.runId ?? "",
    contextTokens: 1000,
    runWait: { pollMs: 2_000, maxMs: 600_000 },
    searchTopK: { fallback: 8, byModel: {} },
    signal: new AbortController().signal,
    ...budget,
  });

  expect(reply).toEqual({ ok: false, error: { code: "agent_not_in_room" } });
  expect(agentRuntime.calls).toEqual([]);
});

// fails if: the Room's name, a member's name or a message, all now in the prompt (#315), reaches the logs
it("nothing of the prompt is logged: not the Room's name, a member's name nor a message", async () => {
  const deps = makeTestDeps();
  const zz = { subject: "google-zz", email: "zz@acme.test", name: "Zzcanary Person" };
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, zz, "@Atlas zzcanary message");
  const renamed = await renameRoom(deps, owner, { roomId, eventId: randomUUID(), name: "Zzcanary Room" });
  if (!renamed.ok) throw new Error(renamed.error.code);
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  const agentRuntime = new FakeAgentRuntime().willReply("Done.", { inputTokens: 30, outputTokens: 12 });

  const reply = await generateRunReply({ ...deps, agentRuntime }, owner, {
    runId: run?.runId ?? "",
    contextTokens: 1000,
    runWait: { pollMs: 2_000, maxMs: 600_000 },
    searchTopK: { fallback: 8, byModel: {} },
    signal: new AbortController().signal,
    ...budget,
  });

  expect(reply.ok && reply.value.kind).toBe("finished");
  const prompt = JSON.stringify(agentRuntime.calls);
  expect(["Zzcanary Room", "Zzcanary Person", "zzcanary message"].filter((canary) => !prompt.includes(canary))).toEqual(
    [],
  );
  expect(JSON.stringify(deps.logger.lines).toLowerCase()).not.toContain("zzcanary");
});

// fails if: the run asks the Connectors for an image its model cannot see, or does not hand one it can see to the model
// (#709 c2b, review N2)
it.each([
  [true, ["Board.png"]],
  [false, []],
])("a model that sees images (%s) gets the request's image: %j", async (sees, shown) => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId } = await roomWithAgent(deps, ada, "we ship on Friday");
  const sent = await uploadAttachment(deps, owner, { roomId, name: "Board.png", content: new Uint8Array([1, 2]) });
  if (!sent.ok) throw new Error(sent.error.code);
  deps.messageAttachments.willRead(sent.value.id, { kind: "image", mediaType: "image/png", data: "AQI=" });
  const words = "@Atlas look";
  const request = await postMessage(deps, owner, {
    roomId,
    eventId: randomUUID(),
    text: words,
    ...mentionOf(words, agentId),
    attachments: [sent.value.id],
  });
  if (!request.ok) throw new Error(request.error.code);
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: request.value.event.seq, agentIds: [agentId] });
  const agentRuntime = new FakeAgentRuntime().willReply("A board.");
  if (sees) agentRuntime.willSeeImages();

  await generateRunReply({ ...deps, agentRuntime }, owner, {
    runId: run?.runId ?? "",
    contextTokens: 1000,
    runWait: { pollMs: 2_000, maxMs: 600_000 },
    searchTopK: { fallback: 8, byModel: {} },
    signal: new AbortController().signal,
    ...budget,
  });

  expect(agentRuntime.calls.map((call) => (call.images ?? []).map((image) => image.name))).toEqual([shown]);
  expect(deps.messageAttachments.contentsRead).toEqual(sees ? [sent.value.id] : []);
});

// fails if: the model is not told when a reaction replaces its whole response and when it must still answer
it("the model receives the social closure rules", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, ada, "@Atlas thanks!");
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  const agentRuntime = new FakeAgentRuntime().willReply("🙏");
  await generateRunReply({ ...deps, agentRuntime }, owner, {
    runId: run?.runId ?? "",
    contextTokens: 1000,
    runWait: { pollMs: 2_000, maxMs: 600_000 },
    searchTopK: { fallback: 8, byModel: {} },
    signal: new AbortController().signal,
    ...budget,
  });
  const prompt = agentRuntime.calls[0]?.systemPrompt;
  expect(prompt).toContain("social closure");
  expect(prompt).toContain("👍 🙏 🎉 👋");
  expect(prompt).toContain("Never use a reaction after your own question or while an approval is pending");
});

// fails if: the session id the provider keys its prompt cache on changes between runs of the same agent in the same
// Room, is shared by another agent, carries an id as it is, or is longer than OpenAI keeps (#984)
it("the runs of an agent in a Room share one session id, which another agent of the Room does not", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentIds, requestSeq } = await roomWithAgents(deps, ada, ["Atlas", "Hermes"]);
  const [atlasId = "", hermesId = ""] = agentIds;
  const later = await postMessage(deps, owner, { roomId, eventId: randomUUID(), text: "and now?" });
  if (!later.ok) throw new Error(later.error.code);
  const runs = [
    ...(await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds })),
    ...(await queueRuns(deps, owner, { roomId, triggerSeq: later.value.event.seq, agentIds: [atlasId] })),
  ];
  const agentRuntime = new FakeAgentRuntime().willReply("One.").willReply("Two.").willReply("Three.");

  for (const run of runs) {
    await generateRunReply({ ...deps, agentRuntime }, owner, {
      runId: run.runId,
      contextTokens: 1000,
      runWait: { pollMs: 2_000, maxMs: 600_000 },
      searchTopK: { fallback: 8, byModel: {} },
      signal: new AbortController().signal,
      ...budget,
    });
  }

  const [atlas = "", hermes, atlasAgain] = agentRuntime.calls.map((call) => call.sessionId ?? "");
  expect(atlasAgain).toBe(atlas);
  expect(hermes).not.toBe(atlas);
  expect(atlas.length).toBeLessThanOrEqual(64);
  expect([atlas, hermes].join()).not.toMatch(new RegExp([roomId, atlasId, hermesId].join("|")));
});

// fails if: the run's ceiling of output tokens does not reach the model, or the budget ignores the model's window as
// the runtime knows it (#984)
it("forwards the output ceiling while a larger model window keeps the conversation policy", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId } = await roomWithAgent(deps, ada, "an older message ".repeat(40));
  const later = await postMessage(deps, owner, { roomId, eventId: randomUUID(), text: "@Atlas sum it up" });
  if (!later.ok) throw new Error(later.error.code);
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: later.value.event.seq, agentIds: [agentId] });
  const narrow = new FakeAgentRuntime().willReply("One.");
  const wide = new FakeAgentRuntime().withWindows({ "test-small": 8 * 1000 }).willReply("Two.");

  for (const agentRuntime of [narrow, wide]) {
    await generateRunReply({ ...deps, agentRuntime }, owner, {
      runId: run?.runId ?? "",
      contextTokens: 100,
      maxOutputTokens: 2048,
      runWait: { pollMs: 2_000, maxMs: 600_000 },
      searchTopK: { fallback: 8, byModel: {} },
      signal: new AbortController().signal,
      ...budget,
    });
  }

  expect(narrow.calls[0]).toMatchObject({ maxOutputTokens: 2048, contextCut: true });
  expect(narrow.calls[0]?.messages).toHaveLength(1);
  expect(wide.calls[0]).toMatchObject({ maxOutputTokens: 2048, contextCut: true });
  expect(wide.calls[0]?.messages).toHaveLength(1);
});

// fails if: cache routing is scoped to a Room instead of the workspace and immutable agent version
it("shares a cache key across Rooms of one workspace and version, rotating for edits and other workspaces", async () => {
  const deps = makeTestDeps();
  const scene = await roomWithAgent(deps, ada);
  const foreign = await roomWithAgent(deps, { subject: "globex", email: "owner@globex.test", name: "Bea" });
  const other = await createRoom(deps, scene.owner, { name: "Launch" });
  if (!other.ok) throw new Error(other.error.code);
  const joined = await addRoomAgent(deps, scene.owner, {
    roomId: other.value.id,
    agentId: scene.agentId,
    eventId: randomUUID(),
  });
  if (!joined.ok) throw new Error(joined.error.code);
  const posted = await postMessage(deps, scene.owner, {
    roomId: other.value.id,
    eventId: randomUUID(),
    text: "@Atlas launch?",
  });
  if (!posted.ok) throw new Error(posted.error.code);
  const runtime = new FakeAgentRuntime();
  const generate = async (owner: typeof scene.owner, roomId: string, agentId: string, triggerSeq: number) => {
    const [run] = await queueRuns(deps, owner, { roomId, agentIds: [agentId], triggerSeq });
    runtime.willReply("Ok.");
    await generateRunReply({ ...deps, agentRuntime: runtime }, owner, {
      runId: run?.runId ?? "",
      contextTokens: 1000,
      runWait: { pollMs: 2000, maxMs: 600000 },
      searchTopK: { fallback: 8, byModel: {} },
      signal: new AbortController().signal,
      ...budget,
    });
  };
  await generate(scene.owner, scene.roomId, scene.agentId, scene.requestSeq);
  await generate(scene.owner, other.value.id, scene.agentId, posted.value.event.seq);
  await generate(foreign.owner, foreign.roomId, foreign.agentId, foreign.requestSeq);
  const edited = await editAgent(deps, scene.owner, scene.agentId, { ...ATLAS, instructions: "Answer in French." });
  if (!edited.ok) throw new Error(edited.error.code);
  const later = await postMessage(deps, scene.owner, {
    roomId: scene.roomId,
    eventId: randomUUID(),
    text: "@Atlas again?",
  });
  if (!later.ok) throw new Error(later.error.code);
  await generate(scene.owner, scene.roomId, scene.agentId, later.value.event.seq);
  const [first, same, otherWorkspace, otherVersion] = runtime.calls.map((call) => call.sessionId);
  expect(first).toMatch(/^[\w-]{43}$/);
  expect(same).toBe(first);
  expect(otherWorkspace).not.toBe(first);
  expect(otherVersion).not.toBe(first);
});

// fails if: the runtime's actual A+B+C changes across two runs with no new conversation message
it("sends the same complete A+B+C for two runs without a new message, with D after the conversation", async () => {
  let now = new Date("2026-01-05T09:00:00Z");
  const deps = makeTestDeps({ clock: { now: () => now } });
  const scene = await roomWithAgent(deps, ada);
  const [first] = await queueRuns(deps, scene.owner, {
    roomId: scene.roomId,
    triggerSeq: scene.requestSeq,
    agentIds: [scene.agentId],
  });
  const runtime = new FakeAgentRuntime().willReply("First.").willReply("Second.");
  const generate = (runId: string) =>
    generateRunReply({ ...deps, agentRuntime: runtime }, scene.owner, {
      runId,
      contextTokens: 10_000,
      runWait: { pollMs: 2000, maxMs: 600000 },
      searchTopK: { fallback: 8, byModel: {} },
      signal: new AbortController().signal,
      ...budget,
    });
  const firstId = first?.runId ?? "";
  await generate(firstId);
  await changeRunState(deps, scene.owner, { runId: firstId, status: "working" });
  await changeRunState(deps, scene.owner, { runId: firstId, status: "failed", outcome: "timeout" });
  now = new Date("2026-01-06T09:00:00Z");
  const next = await retryRun(deps, scene.owner, { roomId: scene.roomId, runId: firstId });
  if (!next.ok) throw new Error(next.error.code);
  await generate(next.value.runId);
  const prefix = runtime.calls.map((call) => JSON.stringify([call.systemPrompt, ...call.messages]));
  expect(prefix[0]).toBe(prefix[1]);
  expect(runtime.calls[0]?.contextSuffix).toContain("Today is Monday");
  expect(runtime.calls[1]?.contextSuffix).toContain("Today is Tuesday");
  expect(runtime.calls[0]?.sessionId).toBe(runtime.calls[1]?.sessionId);
});

// fails if: ending an earlier run removes fixed wait instructions while the conversation stays identical
it("keeps A+B+C stable when an earlier run ends without posting a message", async () => {
  const deps = makeTestDeps();
  const scene = await roomWithAgents(deps, ada, ["Hermes", "Atlas"]);
  const [earlier, target] = await queueRuns(deps, scene.owner, {
    roomId: scene.roomId,
    triggerSeq: scene.requestSeq,
    agentIds: scene.agentIds,
  });
  const runtime = new FakeAgentRuntime().willReply("First.").willReply("Second.");
  const generate = (runId: string) =>
    generateRunReply({ ...deps, agentRuntime: runtime }, scene.owner, {
      runId,
      contextTokens: 10_000,
      runWait: { pollMs: 2000, maxMs: 600000 },
      searchTopK: { fallback: 8, byModel: {} },
      signal: new AbortController().signal,
      ...budget,
    });
  await generate(target?.runId ?? "");
  for (const run of [earlier, target]) {
    await changeRunState(deps, scene.owner, { runId: run?.runId ?? "", status: "working" });
    await changeRunState(deps, scene.owner, { runId: run?.runId ?? "", status: "failed", outcome: "timeout" });
  }
  const next = await retryRun(deps, scene.owner, { roomId: scene.roomId, runId: target?.runId ?? "" });
  if (!next.ok) throw new Error(next.error.code);
  await generate(next.value.runId);
  const [before, after] = runtime.calls;
  expect(before?.messages).toEqual(after?.messages);
  expect(before?.systemPrompt).toBe(after?.systemPrompt);
  expect(runtime.toolsOffered).toEqual([["wait_for_run"], ["wait_for_run"]]);
  expect(runtime.toolsDescribed[0]).toEqual(runtime.toolsDescribed[1]);
});

// fails if: the variable spelling of the weekday changes C and toggles history tools at the total ceiling
it("keeps A+B+C stable at the total ceiling when only Monday changes to Wednesday", async () => {
  let now = new Date("2026-01-05T09:00:00Z");
  const deps = makeTestDeps({ clock: { now: () => now } });
  const scene = await roomWithAgent(deps, ada, "older message");
  await renameRoom(deps, scene.owner, { roomId: scene.roomId, eventId: randomUUID(), name: "GeneralX" });
  const posted = await postMessage(deps, scene.owner, {
    roomId: scene.roomId,
    eventId: randomUUID(),
    text: "@Atlas answer",
  });
  if (!posted.ok) throw new Error(posted.error.code);
  const [run] = await queueRuns(deps, scene.owner, {
    roomId: scene.roomId,
    triggerSeq: posted.value.event.seq,
    agentIds: [scene.agentId],
  });
  const runtime = new FakeAgentRuntime();
  const generate = async (runId: string, ceiling: number) => {
    runtime.willReply("Ok.");
    await generateRunReply({ ...deps, agentRuntime: runtime }, scene.owner, {
      runId,
      contextTokens: 10_000,
      mostContextTokens: ceiling,
      runWait: { pollMs: 2000, maxMs: 600000 },
      searchTopK: { fallback: 8, byModel: {} },
      signal: new AbortController().signal,
      ...budget,
    });
    const call = runtime.calls.at(-1);
    if (!call) throw new Error("The runtime was not called");
    return call;
  };
  const firstId = run?.runId ?? "";
  // Find the actual boundary so changes to fixed instructions cannot turn this into a loose-budget test.
  let low = 1;
  let high = 32_000;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    const call = await generate(firstId, middle);
    if (call.messages.length === 2) high = middle;
    else low = middle + 1;
  }
  const before = await generate(firstId, low);
  expect(before.messages).toHaveLength(2);
  await changeRunState(deps, scene.owner, { runId: firstId, status: "working" });
  await changeRunState(deps, scene.owner, { runId: firstId, status: "failed", outcome: "timeout" });
  now = new Date("2026-01-07T09:00:00Z");
  const next = await retryRun(deps, scene.owner, { roomId: scene.roomId, runId: firstId });
  if (!next.ok) throw new Error(next.error.code);
  const after = await generate(next.value.runId, low);
  expect(JSON.stringify([before.systemPrompt, ...before.messages])).toBe(
    JSON.stringify([after.systemPrompt, ...after.messages]),
  );
  expect(runtime.toolsOffered.at(-2)).toEqual(runtime.toolsOffered.at(-1));
});
