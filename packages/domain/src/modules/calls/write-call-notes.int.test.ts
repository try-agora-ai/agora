import { expect, it } from "vitest";
import type { MeetingNotes, MeetingNotesWriter } from "../../ports/meeting-notes-writer.ts";
import { callWithLines, fakeCallMedia, fakeCallServices } from "../../testing/calls.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { roomWithAgent } from "../../testing/runs.ts";
import { grantCredits, setWorkspacePlan, usageCostBySource } from "../billing/index.ts";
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
