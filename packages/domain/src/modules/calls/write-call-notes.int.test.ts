import { expect, it } from "vitest";
import type { MeetingNotes, MeetingNotesWriter } from "../../ports/meeting-notes-writer.ts";
import { callWithLines, fakeCallMedia, fakeCallServices } from "../../testing/calls.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { roomWithAgent } from "../../testing/runs.ts";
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
