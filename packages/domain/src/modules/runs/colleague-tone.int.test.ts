import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { ATLAS, roomWithAgent } from "../../testing/runs.ts";
import { editAgent } from "../agents/index.ts";
import { createSkill } from "../library/index.ts";
import { createConversation, postMessage } from "../rooms/index.ts";
import { queueRuns } from "./queue-runs.ts";
import { postMessageAndRequestRuns } from "./request-runs.ts";
import { buildRunContext } from "./run-context.ts";
import { CONTEXT_READING_INSTRUCTIONS, HISTORY_INSTRUCTIONS } from "./run-prompt.ts";

// #875: every run, in a Room or in a personal conversation, tells the agent how to talk with people, before the agent's
// own instructions, which win on style; being an AI is never up to them. #984: the tone opens the prompt, and the
// section of when and where the run is follows the fixed parts.

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };

const TONE = [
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

const INSTRUCTIONS = ATLAS.instructions;

const promptOf = async (deps: TestDeps, auth: AuthContext, runId: string) => {
  const context = await buildRunContext(deps, auth, { runId, contextTokens: 100_000 });
  if (!context.ok) throw new Error(context.error.code);
  return [context.value.systemPrompt, context.value.contextSuffix].join("\n\n");
};

// fails if: a Room agent or Metis can answer without the fixed instructions to ground facts, admit missing evidence
// and reject false premises, or those instructions move out of the fixed prefix
it.each(["Room", "Metis"])("%s receives the fixed instructions to abstain when evidence is missing", async (kind) => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, ada);
  let runId: string;
  if (kind === "Room") {
    const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
    runId = run?.runId ?? "";
  } else {
    const conversation = await createConversation(deps, owner, { title: "Launch" });
    if (!conversation.ok) throw new Error(conversation.error.code);
    const posted = await postMessageAndRequestRuns(deps, owner, {
      roomId: conversation.value.id,
      eventId: randomUUID(),
      text: "Who owns the launch?",
    });
    if (!posted.ok) throw new Error(posted.error.code);
    runId = deps.runLauncher.launched[0]?.runId ?? "";
  }

  const context = await buildRunContext(deps, owner, { runId, contextTokens: 100_000 });
  if (!context.ok) throw new Error(context.error.code);
  const fixed = context.value.prompt.fixed[0];
  expect(fixed).toContain(
    "Ground factual answers in the conversation, its memory, or sources retrieved with the supplied tools. Never invent missing facts or infer an assignment from who spoke or who is present.",
  );
  expect(fixed).toContain(
    "If the available evidence does not establish the answer, explicitly say you do not know. When relevant, search the history or other sources first, but only with tools supplied in this run; never claim to have searched without a tool result.",
  );
  expect(fixed).toContain(
    "Check the premise of a question against the evidence before answering. If it contradicts the conversation, correct it with what the conversation actually says and explicitly state that you do not know the requested explanation; never invent a reason for an event that is not established.",
  );
  expect(context.value.systemPrompt.startsWith(`${fixed}\n\n`)).toBe(true);
});

// fails if: a run in a Room misses the section, it comes after the agent's instructions, or the context comes before it
it("a run in a Room opens with the section, then the agent's instructions, then the context", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, ada);
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });

  const prompt = await promptOf(deps, owner, run?.runId ?? "");

  expect(
    prompt.startsWith(
      `${TONE}\n\n${INSTRUCTIONS}\n\n${HISTORY_INSTRUCTIONS}\n\n${CONTEXT_READING_INSTRUCTIONS}\n\nContext of this conversation:`,
    ),
  ).toBe(true);
});

// fails if: a run of a personal conversation misses the section or has it after the agent's instructions
it("a run in a personal conversation has the section before the agent's instructions", async () => {
  const deps = makeTestDeps();
  const { owner, agentId } = await roomWithAgent(deps, ada);
  const conversation = await createConversation(deps, owner, { title: "Mine" });
  if (!conversation.ok) throw new Error(conversation.error.code);
  const message = await postMessage(deps, owner, {
    roomId: conversation.value.id,
    eventId: randomUUID(),
    text: "what is open?",
  });
  if (!message.ok) throw new Error(message.error.code);
  // No agent of the workspace enters a personal conversation; the run Metis will have there (#799) is written by hand.
  const runId = randomUUID();
  await deps.db.$client.query(
    `insert into run (id, workspace_id, room_id, agent_id, agent_version_id, trigger_seq, requested_by, status,
       created_at, cost_micro_usd)
     select $1, workspace_id, $2, id, current_version_id, $3, $4, 'queued', now(), 0 from agent where id = $5`,
    [runId, conversation.value.id, message.value.event.seq, owner.userId, agentId],
  );

  const prompt = await promptOf(deps, owner, runId);

  expect(prompt.startsWith(`${TONE}\n\n${INSTRUCTIONS}\n\n`)).toBe(true);
});

// fails if: Metis's real personal run omits the tone or the explicit limit against promising actions without tools
it("Metis receives the tone and the limits on external actions in its personal run", async () => {
  const deps = makeTestDeps();
  const { owner } = await roomWithAgent(deps, ada);
  const conversation = await createConversation(deps, owner, { title: "Launch" });
  if (!conversation.ok) throw new Error(conversation.error.code);
  const posted = await postMessageAndRequestRuns(deps, owner, {
    roomId: conversation.value.id,
    eventId: randomUUID(),
    text: "How is the launch going?",
  });
  if (!posted.ok) throw new Error(posted.error.code);
  const runId = deps.runLauncher.launched[0]?.runId ?? "";

  const prompt = await promptOf(deps, owner, runId);

  expect(prompt).toContain("You are Metis, the assistant in this private conversation.");
  expect(prompt.startsWith(`${TONE}\n\n`)).toBe(true);
  expect(prompt.indexOf(TONE)).toBeLessThan(prompt.indexOf("Skills you have."));
});

// fails if: the section comes after an item of the agent's version, or an item of the Room that changes with each run
// (the context, the activity board) comes before one (#984: the prompt cache keeps the fixed prefix)
it("the section and the agent's version come before every item of the Room that changes with each run", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, ada);
  const skill = await createSkill(deps, owner, {
    name: "Customer research",
    description: "Turns interviews into findings",
    whenToUse: "Use when the person asks about customer interviews.",
    instructions: "Quote the customer, then name the pattern.",
    toolIds: [],
  });
  if (!skill.ok) throw new Error(skill.error.code);
  const edited = await editAgent(deps, owner, agentId, { ...ATLAS, skillIds: [skill.value.id] });
  if (!edited.ok) throw new Error(edited.error.code);
  // The first run stays open, so the second one's context has the Room's activity board.
  await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  const later = await postMessage(deps, owner, { roomId, eventId: randomUUID(), text: "@Atlas and now?" });
  if (!later.ok) throw new Error(later.error.code);
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: later.value.event.seq, agentIds: [agentId] });

  const prompt = await promptOf(deps, owner, run?.runId ?? "");

  const at = [
    "How you talk with people:",
    INSTRUCTIONS,
    "Skills you have.",
    "Context of this conversation:",
    "Activity board of this Room",
  ].map((text) => prompt.indexOf(text));
  expect(at.every((index) => index >= 0)).toBe(true);
  expect(at).toEqual([...at].sort((a, b) => a - b));
});
