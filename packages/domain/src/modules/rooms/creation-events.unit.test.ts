import { expect, it } from "vitest";
import { toRoomEvent } from "./rooms.repo.ts";

const id = "0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4";
const tool = { id, name: "Linear" };
const proposal = {
  kind: "skill",
  name: "Refunds",
  description: "Help",
  whenToUse: "When asked",
  instructions: "Check the order",
  tools: [tool],
};
const item = { kind: "skill", id, name: "Refunds" };
const row = (type: string, payload: unknown): Parameters<typeof toRoomEvent>[0] => ({
  seq: 3,
  eventId: id,
  type,
  authorType: type === "creation.proposed" ? "agent" : "system",
  authorId: type === "creation.proposed" ? id : null,
  payload,
  createdAt: new Date("2026-11-05T10:00:00.000Z"),
});

it("stored proposals and decisions keep their complete payloads", () => {
  expect(toRoomEvent(row("creation.proposed", { proposalId: id, proposal }))).toEqual({
    seq: 3,
    eventId: id,
    type: "creation.proposed",
    author: { type: "agent", id },
    payload: { proposalId: id, proposal },
    createdAt: new Date("2026-11-05T10:00:00.000Z"),
  });
  for (const tools of [[], [tool]])
    expect(toRoomEvent(row("creation.proposed", { proposalId: id, proposal: { ...proposal, tools } })).payload).toEqual(
      { proposalId: id, proposal: { ...proposal, tools } },
    );
  expect(toRoomEvent(row("creation.completed", { proposalId: id, decidedBy: id, item })).payload).toEqual({
    proposalId: id,
    decidedBy: id,
    item,
  });
  expect(toRoomEvent(row("creation.declined", { proposalId: id, decidedBy: id })).payload).toEqual({
    proposalId: id,
    decidedBy: id,
  });
});

// fails if: creation decisions consume an older action result in the same log
it("an action result is still decoded beside creation decisions", () => {
  expect(toRoomEvent(row("action.finished", { approvalId: id, runId: id, status: "executed" }))).toEqual({
    seq: 3,
    eventId: id,
    type: "action.finished",
    author: { type: "system" },
    payload: { approvalId: id, runId: id, status: "executed", toolCalled: undefined },
    createdAt: new Date("2026-11-05T10:00:00.000Z"),
  });
});

it.each([
  undefined,
  null,
  1,
  "skill",
  [],
  {},
  { ...proposal, kind: "agent" },
  { ...proposal, tools: null },
  { ...proposal, tools: {} },
  ...["name", "description", "whenToUse", "instructions"].flatMap((field) => [
    { ...proposal, [field]: null },
    { ...proposal, [field]: 3 },
  ]),
  { ...proposal, tools: [null] },
  { ...proposal, tools: ["Linear"] },
  { ...proposal, tools: [{ id, name: null }] },
  { ...proposal, tools: [{ id: null, name: "Linear" }] },
])("an invalid stored proposal %j is refused", (invalid) => {
  expect(() => toRoomEvent(row("creation.proposed", { proposalId: id, proposal: invalid }))).toThrow(
    "A proposal event is incomplete",
  );
});

it.each([undefined, null, 1, {}])("a proposal without its string id %j is refused", (proposalId) => {
  expect(() => toRoomEvent(row("creation.proposed", { proposalId, proposal }))).toThrow(
    "A proposal event is incomplete",
  );
});

it.each(["creation.completed", "creation.declined"])("%s requires both ids before it is decoded", (type) => {
  for (const payload of [null, {}, { proposalId: 1, decidedBy: id, item }, { proposalId: id, decidedBy: null, item }])
    expect(() => toRoomEvent(row(type, payload))).toThrow(`A ${type} event has no proposal`);
});

it.each([
  undefined,
  null,
  "skill",
  1,
  [],
  {},
  { ...item, kind: "agent" },
  { ...item, id: null },
  { ...item, name: null },
])("an invalid created item %j is refused", (invalid) => {
  expect(() => toRoomEvent(row("creation.completed", { proposalId: id, decidedBy: id, item: invalid }))).toThrow(
    "A creation.completed event has no item",
  );
});
