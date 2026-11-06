import { expect, it } from "vitest";
import {
  AcceptedProposal,
  AcceptProposalBody,
  CreatedItem,
  ProposalDraft,
  ProposalParam,
  ProposedItem,
} from "./creation-proposals.ts";
import { ProposalId } from "./ids.ts";
import { ProblemCode } from "./problem.ts";
import { RoomEvent, RoomEventType } from "./rooms.ts";

const id = "0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4";
const proposalId = `proposal_${id}`;
const tool = { id: `tool_${id}`, name: "Linear" };
const fields = {
  name: "Refunds",
  description: "Handle refunds",
  whenToUse: "When asked",
  instructions: "Check the order",
};
const proposed = { kind: "skill", ...fields, tools: [tool] };
const created = { kind: "skill", id: `skill_${id}`, name: "Refunds" };
const body = { ...fields, toolIds: [tool.id] };
const skill = {
  id: created.id,
  ...fields,
  version: 1,
  archived: false,
  editedAt: "2026-11-05T10:00:00.000Z",
  tools: [tool],
  usedBy: [],
  origin: "workspace",
};

it("proposal ids have their own public prefix and a valid UUID", () => {
  expect(ProposalId.parse(proposalId)).toBe(proposalId);
  for (const invalid of [id, `room_${id}`, "proposal_invalid", "", null])
    expect(ProposalId.safeParse(invalid).success).toBe(false);
});

it("a proposed Skill keeps its fields and named Tools without creating an item", () => {
  expect(ProposedItem.parse(proposed)).toEqual(proposed);
  expect(ProposedItem.parse({ ...proposed, tools: [] })).toEqual({ ...proposed, tools: [] });
  expect(ProposedItem.safeParse({ ...proposed, kind: "agent" }).success).toBe(false);
  expect(ProposedItem.safeParse({ ...proposed, extra: true }).success).toBe(false);
  expect(ProposedItem.safeParse({ ...proposed, tools: [{ ...tool, extra: true }] }).success).toBe(false);
  expect(ProposedItem.safeParse({ ...proposed, tools: [{ ...tool, id: `skill_${id}` }] }).success).toBe(false);
});

it.each(["name", "description", "whenToUse", "instructions", "tools"])(
  "a proposed Skill requires a valid %s",
  (field) => {
    const missing = Object.fromEntries(Object.entries(proposed).filter(([key]) => key !== field));
    expect(ProposedItem.safeParse(missing).success).toBe(false);
    expect(ProposedItem.safeParse({ ...proposed, [field]: null }).success).toBe(false);
  },
);

it("a draft validates the Skill fields but allows unknown Tool ids for later filtering", () => {
  expect(ProposalDraft.parse({ kind: "skill", ...fields, name: " Refunds ", toolIds: ["outside-the-list"] })).toEqual({
    kind: "skill",
    ...fields,
    toolIds: ["outside-the-list"],
  });
  expect(ProposalDraft.safeParse({ kind: "agent", ...body }).success).toBe(false);
  expect(ProposalDraft.safeParse({ kind: "skill", ...body, extra: true }).success).toBe(false);
  expect(ProposalDraft.safeParse({ kind: "skill", ...body, toolIds: [1] }).success).toBe(false);
  expect(ProposalDraft.parse({ kind: "skill", ...body, toolIds: Array(100).fill("outside") }).toolIds).toHaveLength(
    100,
  );
  expect(ProposalDraft.safeParse({ kind: "skill", ...body, toolIds: Array(101).fill("outside") }).success).toBe(false);
  const refused = ProposalDraft.safeParse({ kind: "skill", ...body, name: " " });
  expect(refused.success ? [] : refused.error.issues.map(({ message, path }) => ({ message, path }))).toEqual([
    { message: "Enter a name for the skill.", path: ["name"] },
  ]);
});

it("route parameters identify a conversation and a proposal, and nothing else", () => {
  const params = { conversationId: `room_${id}`, proposalId };
  expect(ProposalParam.parse(params)).toEqual(params);
  for (const invalid of [
    { ...params, proposalId: id },
    { ...params, conversationId: proposalId },
    { ...params, extra: true },
    { proposalId },
    { conversationId: params.conversationId },
  ])
    expect(ProposalParam.safeParse(invalid).success).toBe(false);
});

it("accepting sends no fields or the complete edited Skill through the same strict body", () => {
  expect(AcceptProposalBody.parse({})).toEqual({});
  expect(AcceptProposalBody.parse({ skill: body })).toEqual({ skill: body });
  for (const invalid of [
    { skill: null },
    { skill: { ...body, name: "" } },
    { skill: { ...body, toolIds: [id] } },
    { skill: body, extra: true },
  ])
    expect(AcceptProposalBody.safeParse(invalid).success).toBe(false);
});

it("created items and accepted responses keep the Skill id and complete response", () => {
  expect(CreatedItem.parse(created)).toEqual(created);
  expect(AcceptedProposal.parse({ kind: "skill", skill })).toEqual({ kind: "skill", skill });
  for (const invalid of [
    { ...created, kind: "agent" },
    { ...created, id: proposalId },
    { ...created, extra: true },
    { kind: "skill", id: created.id },
  ])
    expect(CreatedItem.safeParse(invalid).success).toBe(false);
  for (const invalid of [
    { kind: "agent", skill },
    { kind: "skill" },
    { kind: "skill", skill: { ...skill, id: proposalId } },
    { kind: "skill", skill, extra: true },
  ])
    expect(AcceptedProposal.safeParse(invalid).success).toBe(false);
});

const base = { seq: 1, eventId: id, createdAt: "2026-11-05T10:00:00.000Z" };
const variants = [
  {
    ...base,
    type: "creation.proposed",
    author: { type: "agent", id: `agent_${id}` },
    payload: { proposalId, proposal: proposed },
  },
  {
    ...base,
    type: "creation.completed",
    author: { type: "system" },
    payload: { proposalId, decidedBy: `user_${id}`, item: created },
  },
  { ...base, type: "creation.declined", author: { type: "system" }, payload: { proposalId, decidedBy: `user_${id}` } },
];
// The lazy union resolves all variants on its first parse; check them in that same behavioral case.
it("the log validates every creation variant with its author and payload", () => {
  for (const event of variants) {
    expect(RoomEvent.parse(event)).toEqual(event);
    expect(RoomEventType.parse(event.type)).toBe(event.type);
    for (const invalid of [
      { ...event, type: "creation.invalid" },
      { ...event, author: { type: "user", id: `user_${id}` } },
      { ...event, payload: {} },
      { ...event, payload: { ...event.payload, extra: true } },
      { ...event, seq: 0 },
      { ...event, eventId: "invalid" },
      { ...event, createdAt: "yesterday" },
      { ...event, extra: true },
    ])
      expect(RoomEvent.safeParse(invalid).success).toBe(false);
  }
});

it("an already decided proposal has a stable public problem code", () => {
  expect(ProblemCode.parse("proposal_decided")).toBe("proposal_decided");
  expect(ProblemCode.safeParse("proposal_invalid_decision").success).toBe(false);
});
