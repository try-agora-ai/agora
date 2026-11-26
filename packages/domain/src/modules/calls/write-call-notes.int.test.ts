import { randomUUID } from "node:crypto";
import { toPublicId } from "@agora/contracts";
import { expect, it } from "vitest";
import type { MeetingNotes, MeetingNotesWriter } from "../../ports/meeting-notes-writer.ts";
import { callWithLines, fakeCallMedia, fakeCallServices } from "../../testing/calls.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { roomWithAgent } from "../../testing/runs.ts";
import { grantCredits, setWorkspacePlan, usageCostBySource } from "../billing/index.ts";
import { postRunReply, queueRuns, startRunWorking } from "../runs/index.ts";
import { endCall, receiveBridgeUtterance, startCall } from "./index.ts";
import { getRoomCall } from "./room-calls.ts";
import { writeCallNotes } from "./write-call-notes.ts";

const NOTES: MeetingNotes = {
  summary: "The team set the launch date.",
  decisions: ["Launch on December 2"],
  tasks: [{ title: "Send the deck", owner: "Ada", due: "Thursday" }],
  openQuestions: [],
};

/** A writer that answers `NOTES` and records what it was given. */
function fakeWriter(): MeetingNotesWriter & { inputs: Array<{ speaker: string; text: string }[]> } {
  const inputs: Array<{ speaker: string; text: string }[]> = [];
  return {
    model: "fake-notes",
    inputs,
    async write(input) {
      inputs.push(input.lines);
      return NOTES;
    },
  };
}

// fails if: an ended call's notes are not written from its lines, are written twice, or are missing from its page
it("an ended call's notes are written once from its transcript and shown on its page", async () => {
  const writer = fakeWriter();
  const deps = makeTestDeps({ calls: { ...fakeCallServices(), notesWriter: writer }, callMedia: fakeCallMedia() });
  const room = await roomWithAgent(deps, { subject: "ada", email: "ada@acme.test", name: "Ada" });
  const { callId } = await callWithLines(deps, room.owner, {
    roomId: room.roomId,
    agentId: room.agentId,
    lines: ["Launch on December 2.", "I send the deck Thursday."],
    end: true,
  });

  const scope = { workspaceId: room.owner.workspaceId, callId };
  expect(await writeCallNotes(deps, scope)).toEqual({ status: "written" });
  expect(await writeCallNotes(deps, scope)).toEqual({ status: "already" });
  expect(writer.inputs).toEqual([
    [
      { speaker: "Ada", text: "Launch on December 2." },
      { speaker: "Ada", text: "I send the deck Thursday." },
    ],
  ]);
  const page = await getRoomCall(deps, room.owner, { roomId: room.roomId, callId });
  expect(page.ok && page.value.notes).toEqual(NOTES);
});

// fails if: a call still going on, or one with no line, gets notes
it("a call still active, or with nothing said, has no notes", async () => {
  const writer = fakeWriter();
  const deps = makeTestDeps({ calls: { ...fakeCallServices(), notesWriter: writer }, callMedia: fakeCallMedia() });
  const room = await roomWithAgent(deps, { subject: "ada", email: "ada@acme.test", name: "Ada" });
  const live = await callWithLines(deps, room.owner, {
    roomId: room.roomId,
    agentId: room.agentId,
    lines: ["Hi"],
    end: false,
  });
  expect(await writeCallNotes(deps, { workspaceId: room.owner.workspaceId, callId: live.callId })).toEqual({
    status: "skipped",
  });
  expect(writer.inputs).toEqual([]);
});

/** #1338: a writer whose call cost 10,000 tokens in and 500 out, US$ 0.00125. */
function pricedWriter(): MeetingNotesWriter & { calls: number } {
  const writer = {
    model: "gpt-6-luna",
    calls: 0,
    async write() {
      writer.calls += 1;
      return {
        ...NOTES,
        usage: {
          inputTokens: 10_000,
          outputTokens: 500,
          reasoningTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          totalTokens: 10_500,
          costUsd: 0.00125,
          billingPath: "api" as const,
          priceVersion: "2026-11-24",
        },
      };
    },
  };
  return writer;
}

const CANARY = "canary-5d1a-roadmap";

// fails if: the notes' call writes no usage event, writes it twice for the same step, or keeps what was said in the
// event, the notes' log lines or what is stored with the call's notes
it("the notes' call is one usage event, once for the same step, without what was said", async () => {
  const writer = pricedWriter();
  const deps = makeTestDeps({ calls: { ...fakeCallServices(), notesWriter: writer }, callMedia: fakeCallMedia() });
  const room = await roomWithAgent(deps, { subject: "ada", email: "ada@acme.test", name: "Ada" });
  const { callId } = await callWithLines(deps, room.owner, {
    roomId: room.roomId,
    agentId: room.agentId,
    lines: [`The ${CANARY} ships in May.`],
    end: true,
  });

  const scope = { workspaceId: room.owner.workspaceId, callId, attempt: "wf-1:act-3:1" };
  expect(await writeCallNotes(deps, scope)).toEqual({ status: "written" });
  expect(await writeCallNotes(deps, scope)).toEqual({ status: "already" });

  expect(await usageCostBySource(deps, room.owner, { since: new Date(0) })).toEqual([
    { source: "call_notes", events: 1, costMicroUsd: 1250, millicredits: 375 },
  ]);
  const page = await getRoomCall(deps, room.owner, { roomId: room.roomId, callId });
  expect(page.ok && page.value.notes).toEqual(NOTES);
  expect(JSON.stringify(deps.logger.lines)).not.toContain(CANARY);
});

// fails if: out of credits with the switch on the notes are still written, or they do not come once credits came in
it("out of credits with the switch on, the notes wait, and are written once credits come in", async () => {
  const writer = pricedWriter();
  const deps = makeTestDeps({
    calls: { ...fakeCallServices(), notesWriter: writer },
    callMedia: fakeCallMedia(),
    billing: { enforcement: "on", runReserveMillicredits: 5_000 },
  });
  const room = await roomWithAgent(deps, { subject: "ada", email: "ada@acme.test", name: "Ada" });
  const { callId } = await callWithLines(deps, room.owner, {
    roomId: room.roomId,
    agentId: room.agentId,
    lines: ["Launch on December 2."],
    end: true,
  });
  await setWorkspacePlan(deps, room.owner, { plan: "enterprise", actor: "operator:test" });
  const scope = { workspaceId: room.owner.workspaceId, callId };

  const paused = await writeCallNotes(deps, scope);
  await grantCredits(deps, room.owner, {
    kind: "top_up",
    amountMillicredits: 1_000,
    expiresAt: null,
    source: "operator",
    actor: "operator:test",
    idempotencyKey: "top-up",
  });
  const resumed = await writeCallNotes(deps, scope);

  expect({ paused, resumed, calls: writer.calls }).toEqual({
    paused: { status: "out_of_credits", retryInMs: 900_000 },
    resumed: { status: "written" },
    calls: 1,
  });
});

/**
 * Stands in for the notes model: a question is open unless someone else answers it before the next question.
 * The model's instruction is "questions asked and not answered"; this is that rule, so the saved notes show whether
 * the transcript the writer was given contained the answer.
 */
function openQuestionsOf(lines: Array<{ speaker: string; text: string }>): string[] {
  const open: string[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (line === undefined || !line.text.endsWith("?")) continue;
    let answered = false;
    for (const later of lines.slice(index + 1)) {
      if (later.text.endsWith("?")) break;
      if (later.speaker !== line.speaker) {
        answered = true;
        break;
      }
    }
    if (!answered) open.push(line.text);
  }
  return open;
}

/** A writer that lists, as the notes model is instructed to, the questions the transcript left unanswered. */
function transcriptWriter(): MeetingNotesWriter {
  return {
    model: "fake-notes",
    async write(input) {
      const open = openQuestionsOf(input.lines);
      return {
        summary: open.length === 0 ? "Nothing was left open." : `Left open: ${open.join(" ")}`,
        decisions: [],
        tasks: [],
        openQuestions: open,
      };
    },
  };
}

// fails if: a question an agent answered during the call is listed under open questions, or one nobody answered is not
it("a question an agent answered in the call is not an open question, and one nobody answered still is", async () => {
  const writer = transcriptWriter();
  const deps = makeTestDeps({ calls: { ...fakeCallServices(), notesWriter: writer }, callMedia: fakeCallMedia() });
  const room = await roomWithAgent(deps, { subject: "ada", email: "ada@acme.test", name: "Ada" });
  const started = await startCall(deps, room.owner, {
    roomId: room.roomId,
    agentIds: [room.agentId],
    eventId: randomUUID(),
  });
  if (!started.ok) throw new Error(started.error.code);
  const callId = started.value.callId;
  const ask = async (key: string, text: string) => {
    const heard = await receiveBridgeUtterance(deps, {
      callId,
      speaker: toPublicId("user", room.owner.userId),
      key,
      text,
      durationMs: 1000,
    });
    if (!heard.ok || heard.value === null) throw new Error("the call's line was not written");
    return heard.value.seq;
  };
  const asked = await ask("london", "What time is it in London?");
  const [queued] = await queueRuns(deps, room.owner, {
    roomId: room.roomId,
    triggerSeq: asked,
    agentIds: [room.agentId],
  });
  if (queued === undefined) throw new Error("the agent's run was not queued");
  const working = await startRunWorking(deps, room.owner, { runId: queued.runId });
  if (!working.ok || working.value.removed || working.value.waiting) throw new Error("the agent's run did not start");
  const posted = await postRunReply(deps, room.owner, { runId: queued.runId, text: "London is on GMT." });
  if (!posted.ok) throw new Error(posted.error.code);
  await ask("collection", "What is in the QA collection?");
  const ended = await endCall(deps, room.owner, { roomId: room.roomId, callId });
  if (!ended.ok) throw new Error(ended.error.code);

  expect(await writeCallNotes(deps, { workspaceId: room.owner.workspaceId, callId })).toEqual({ status: "written" });
  const page = await getRoomCall(deps, room.owner, { roomId: room.roomId, callId });
  expect(page.ok && page.value.notes).toEqual({
    summary: "Left open: What is in the QA collection?",
    decisions: [],
    tasks: [],
    openQuestions: ["What is in the QA collection?"],
  });
});
