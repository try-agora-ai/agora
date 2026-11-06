import { RoomEvent as PublicEvent } from "@agora/contracts";
import type { RoomEvent } from "@agora/domain";
import { expect, it } from "vitest";
import { toRoomEventDto } from "./rooms.dto.ts";

const id = "0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4";
const header = { seq: 2, eventId: id, createdAt: new Date("2026-11-05T10:00:00.000Z") };
const proposed: RoomEvent = {
  ...header,
  type: "creation.proposed",
  author: { type: "agent", id },
  payload: {
    proposalId: id,
    proposal: {
      kind: "skill",
      name: "Refunds",
      description: "Help",
      whenToUse: "When asked",
      instructions: "Check",
      tools: [{ id, name: "Linear" }],
    },
  },
};
const completed: RoomEvent = {
  ...header,
  type: "creation.completed",
  author: { type: "system" },
  payload: { proposalId: id, decidedBy: id, item: { kind: "skill", id, name: "Refunds" } },
};
const declined: RoomEvent = {
  ...header,
  type: "creation.declined",
  author: { type: "system" },
  payload: { proposalId: id, decidedBy: id },
};

it("proposal Tools and authors receive public ids while configuration stays intact", () => {
  expect(PublicEvent.parse(toRoomEventDto(proposed))).toEqual({
    seq: 2,
    eventId: id,
    createdAt: "2026-11-05T10:00:00.000Z",
    type: "creation.proposed",
    author: { type: "agent", id: `agent_${id}` },
    payload: {
      proposalId: `proposal_${id}`,
      proposal: {
        kind: "skill",
        name: "Refunds",
        description: "Help",
        whenToUse: "When asked",
        instructions: "Check",
        tools: [{ id: `tool_${id}`, name: "Linear" }],
      },
    },
  });
});
it("a completed proposal returns the created item's public id and the deciding person", () => {
  expect(PublicEvent.parse(toRoomEventDto(completed))).toEqual({
    seq: 2,
    eventId: id,
    createdAt: "2026-11-05T10:00:00.000Z",
    type: "creation.completed",
    author: { type: "system" },
    payload: {
      proposalId: `proposal_${id}`,
      decidedBy: `user_${id}`,
      item: { kind: "skill", id: `skill_${id}`, name: "Refunds" },
    },
  });
});
it("a declined proposal returns the decision without inventing an item", () => {
  expect(PublicEvent.parse(toRoomEventDto(declined))).toEqual({
    seq: 2,
    eventId: id,
    createdAt: "2026-11-05T10:00:00.000Z",
    type: "creation.declined",
    author: { type: "system" },
    payload: { proposalId: `proposal_${id}`, decidedBy: `user_${id}` },
  });
});
it("a proposal with no agent author is refused at the transport boundary", () => {
  expect(() => toRoomEventDto({ ...proposed, author: { type: "user", id } })).toThrow(
    "A creation.proposed event has no agent as its author",
  );
});
it.each([completed, declined])("$type requires its system author", (event) => {
  expect(() => toRoomEventDto({ ...event, author: { type: "user", id } })).toThrow(
    `A ${event.type} event has no system as its author`,
  );
});

// fails if: the decision mapper consumes an older system event
it("an approval cancellation keeps its original public payload beside creation decisions", () => {
  expect(
    PublicEvent.parse(
      toRoomEventDto({
        ...header,
        type: "approval.cancelled",
        author: { type: "system" },
        payload: { approvalId: id, runId: id, stoppedBy: id },
      }),
    ),
  ).toEqual({
    seq: 2,
    eventId: id,
    createdAt: "2026-11-05T10:00:00.000Z",
    type: "approval.cancelled",
    author: { type: "system" },
    payload: { approvalId: `approval_${id}`, runId: `run_${id}`, stoppedBy: `user_${id}` },
  });
});
