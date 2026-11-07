import { describe, expect, it } from "vitest";
import {
  AllRoomsResponse,
  CitationStatesResponse,
  PostMessageBody,
  RequestAccessBody,
  RoomEvent,
  RoomEventType,
  WorkSearchResponse,
} from "./rooms.ts";

const eventId = "0199e5c2-7f3a-7b4c-8d5e-000000000001";
const atlas = "agent_0199e5c2-7f3a-7b4c-8d5e-0000000000a1";
const nova = "agent_0199e5c2-7f3a-7b4c-8d5e-0000000000a2";
const maya = "user_0199e5c2-7f3a-7b4c-8d5e-0000000000b1";

const agent = (id: string) => ({ type: "agent" as const, id });

describe("PostMessageBody mentions", () => {
  // fails if: a message without mentions stops being accepted, or gets no empty lists
  it("a message without mentions is accepted with empty lists", () => {
    expect(PostMessageBody.parse({ eventId, text: "@Atlas hi" })).toEqual({
      eventId,
      text: "@Atlas hi",
      mentions: [],
      mentionSpans: [],
    });
  });

  // fails if: the positions of a mention are not kept as sent
  it("two agents and a person, each with the place of its mention in the text", () => {
    const body = {
      eventId,
      text: "@Atlas and @Nova, ask @Maya",
      mentions: [agent(atlas), agent(nova), { type: "user", id: maya }],
      mentionSpans: [
        { start: 0, end: 6, ...agent(atlas) },
        { start: 11, end: 16, ...agent(nova) },
        { start: 22, end: 27, type: "user", id: maya },
      ],
    };
    expect(PostMessageBody.parse(body)).toEqual(body);
  });

  // fails if: one of the broken shapes is accepted
  it.each([
    [
      "the same mention twice in the list",
      { mentions: [agent(atlas), agent(atlas)], mentionSpans: [{ start: 0, end: 6, ...agent(atlas) }] },
    ],
    ["a mention without its place in the text", { mentions: [agent(atlas)], mentionSpans: [] }],
    ["a place for a mention not in the list", { mentions: [], mentionSpans: [{ start: 0, end: 6, ...agent(atlas) }] }],
    [
      "a place past the end of the text",
      { mentions: [agent(atlas)], mentionSpans: [{ start: 8, end: 30, ...agent(atlas) }] },
    ],
    [
      "two places that overlap",
      {
        mentions: [agent(atlas), agent(nova)],
        mentionSpans: [
          { start: 0, end: 6, ...agent(atlas) },
          { start: 4, end: 9, ...agent(nova) },
        ],
      },
    ],
    [
      "the list out of the order of the text",
      {
        mentions: [agent(nova), agent(atlas)],
        mentionSpans: [
          { start: 0, end: 6, ...agent(atlas) },
          { start: 11, end: 16, ...agent(nova) },
        ],
      },
    ],
    ["an agent id given as a person", { mentions: [{ type: "user", id: atlas }], mentionSpans: [] }],
  ])("%s is refused", (_case, mentions) => {
    expect(PostMessageBody.safeParse({ eventId, text: "@Atlas and @Nova, ask @Maya", ...mentions }).success).toBe(
      false,
    );
  });
});

describe("RoomEvent message.posted", () => {
  const message = {
    seq: 5,
    eventId: "0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4",
    type: "message.posted",
    createdAt: "2026-10-02T10:00:00.000Z",
  };
  const atlas = "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e1";

  // fails if: the reply of an agent's run (#19) cannot travel to the web, or loses the request it answers
  it("an agent's reply reads with the agent as its author and the seq of the request", () => {
    const reply = { ...message, author: { type: "agent", id: atlas }, payload: { text: "Friday.", replyToSeq: 2 } };

    expect(RoomEvent.parse(reply)).toEqual(reply);
  });

  // fails if: an agent id passes for a person's, or a person's message claims to answer a request
  it.each([
    [{ type: "user", id: atlas }, { text: "hi" }],
    [
      { type: "agent", id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4" },
      { text: "hi", replyToSeq: 2 },
    ],
    [
      { type: "agent", id: atlas },
      { text: "hi", replyToSeq: 0 },
    ],
  ])("a message by %j with %j is refused", (author, payload) => {
    expect(RoomEvent.safeParse({ ...message, author, payload }).success).toBe(false);
  });

  const dataSourceId = "datasource_0199e5c2-7f3a-7b4c-8d5e-6f708192a3f1";
  const page = {
    number: 1,
    sourceKind: "notion",
    title: "Launch plan",
    sourceUrl: "https://www.notion.so/acme/launch-plan",
    snippet: "We ship on Friday.",
    documentId: "page-launch-plan",
    dataSourceId,
  };
  const file = {
    number: 2,
    sourceKind: "file",
    title: "memo.md",
    fileId: "file_0199e5c2-7f3a-7b4c-8d5e-6f708192a3f2",
    snippet: "The review is on Thursday.",
    documentId: "file_0199e5c2-7f3a-7b4c-8d5e-6f708192a3f2",
    dataSourceId,
  };

  // fails if: the citations of an agent's reply (#250) cannot travel to the web, or lose the source, the origin or the
  // chunk
  it("an agent's reply reads with its citations: a page with its address, a file with its id", () => {
    const reply = {
      ...message,
      author: { type: "agent", id: atlas },
      payload: { text: "Friday :cite[1] :cite[2].", replyToSeq: 2, citations: [page, file] },
    };

    expect(RoomEvent.parse(reply)).toEqual(reply);
  });

  // fails if: a citation without its number, of a source the Library does not have, or a file cited by an address
  // passes as one (#250)
  it.each([
    ["a citation numbered 0", { ...page, number: 0 }],
    ["a source the Library does not have", { ...page, sourceKind: "dropbox" }],
    ["a file with an address instead of its id", { ...file, fileId: undefined, sourceUrl: "https://files.example" }],
    ["a page with a file id", { ...page, fileId: file.fileId }],
  ])("%s is refused", (_case, citation) => {
    const payload = { text: "Friday :cite[1].", replyToSeq: 2, citations: [citation] };
    expect(RoomEvent.safeParse({ ...message, author: { type: "agent", id: atlas }, payload }).success).toBe(false);
  });
});

describe("RoomEvent of a stopped run (#387)", () => {
  const stopped = {
    seq: 9,
    eventId,
    type: "run.state_changed",
    author: { type: "system" },
    createdAt: "2026-10-26T12:00:00.000Z",
  };
  const run = { runId: "run_0199e5c2-7f3a-7b4c-8d5e-0000000000c1", agentId: atlas, triggerSeq: 2, requestedBy: maya };
  const bea = "user_0199e5c2-7f3a-7b4c-8d5e-0000000000b2";
  const created = {
    approvalId: "approval_0199e5c2-7f3a-7b4c-8d5e-0000000000d1",
    toolName: "Linear",
    operation: "create_issue",
  };

  // fails if: who stopped a run, or the actions it had executed, cannot travel to the web, or the cancellations of #37
  // stop being read (P10 of epic #4)
  it.each([
    ["stopped after an action", { ...run, status: "cancelled", reason: "stopped", stoppedBy: bea, actions: [created] }],
    ["stopped with nothing done", { ...run, status: "cancelled", reason: "stopped", stoppedBy: bea, actions: [] }],
    ["removed from the queue", { ...run, status: "cancelled", reason: "removed_from_queue", stoppedBy: bea }],
    ["cancelled by Temporal (#37)", { ...run, status: "cancelled", reason: "nothing_posted" }],
  ])("%s reads whole", (_case, payload) => {
    expect(RoomEvent.parse({ ...stopped, payload })).toEqual({ ...stopped, payload });
  });

  // fails if: a stop without who stopped, or without the list of actions, passes as one
  it.each([
    ["a stopped run without who stopped it", { ...run, status: "cancelled", reason: "stopped", actions: [] }],
    ["a stopped run without its actions", { ...run, status: "cancelled", reason: "stopped", stoppedBy: bea }],
    [
      "a run removed from the queue without who removed it",
      { ...run, status: "cancelled", reason: "removed_from_queue" },
    ],
  ])("%s is refused", (_case, payload) => {
    expect(RoomEvent.safeParse({ ...stopped, payload }).success).toBe(false);
  });

  // fails if: the approval a stop made unnecessary cannot travel to the web with who stopped the run
  it("an approval cancelled by the stop reads with who stopped the run", () => {
    const cancelled = {
      ...stopped,
      type: "approval.cancelled",
      payload: { approvalId: created.approvalId, runId: run.runId, stoppedBy: bea },
    };
    expect(RoomEvent.parse(cancelled)).toEqual(cancelled);
  });
});

// fails if: adding the public Tool account label rejects old requests or drops the label
it("approval requests accept the public account label and historical requests without it", () => {
  const request = {
    seq: 1,
    eventId,
    type: "approval.requested",
    author: agent(atlas),
    createdAt: "2026-10-26T14:02:00.000Z",
    payload: {
      approvalId: "approval_0199e5c2-7f3a-7b4c-8d5e-0000000000d1",
      runId: "run_0199e5c2-7f3a-7b4c-8d5e-0000000000c1",
      requestedBy: maya,
      toolId: "tool_0199e5c2-7f3a-7b4c-8d5e-0000000000e1",
      toolName: "Linear",
      operation: "create_issue",
      args: { title: "Checkout" },
      expiresAt: "2026-10-27T14:02:00.000Z",
    },
  };
  expect(RoomEvent.safeParse(request).success).toBe(true);
  const labeled = { ...request, payload: { ...request.payload, toolAccountName: "agora-bot@acme.test" } };
  expect(RoomEvent.safeParse(labeled)).toMatchObject({ success: true, data: labeled });
});

describe("RoomEvent of an archive (#439, #440)", () => {
  const archive = (type: string, payload: unknown) => ({
    seq: 9,
    eventId,
    type,
    author: { type: "user", id: maya },
    payload,
    createdAt: "2026-10-31T10:00:00.000Z",
  });

  // fails if: an archive stops saying what it cancelled, an archive of #439 without a count is refused, or a restore
  // stops reading
  it.each([
    ["an archive with what it cancelled", archive("room.archived", { cancelled: { runs: 2, approvals: 1 } })],
    ["an archive of #439, without a count", archive("room.archived", {})],
    ["a restore", archive("room.restored", {})],
  ])("%s reads as written", (_case, event) => {
    expect(RoomEvent.parse(event)).toEqual(event);
  });

  // fails if: a count that is no whole number of zero or more, or a field the archive does not have, is accepted
  it.each([
    ["a negative count", archive("room.archived", { cancelled: { runs: -1, approvals: 0 } })],
    ["a count that is no whole number", archive("room.archived", { cancelled: { runs: 1.5, approvals: 0 } })],
    ["a count without approvals", archive("room.archived", { cancelled: { runs: 1 } })],
    ["a count without runs", archive("room.archived", { cancelled: { approvals: 1 } })],
    ["a field the count does not have", archive("room.archived", { cancelled: { runs: 1, approvals: 0, x: 1 } })],
    ["a count in a restore", archive("room.restored", { cancelled: { runs: 1, approvals: 0 } })],
  ])("%s is refused", (_case, event) => {
    expect(RoomEvent.safeParse(event).success).toBe(false);
  });
});

// fails if: a request for the requester's own account (#626) does not say so, or says it is not one
it.each([
  [true, true],
  [false, false],
])("an approval request with needsAccount %s is accepted: %s", (needsAccount, accepted) => {
  const request = {
    seq: 1,
    eventId,
    type: "approval.requested",
    author: agent(atlas),
    createdAt: "2026-10-26T14:02:00.000Z",
    payload: {
      approvalId: "approval_0199e5c2-7f3a-7b4c-8d5e-0000000000d1",
      runId: "run_0199e5c2-7f3a-7b4c-8d5e-0000000000c1",
      requestedBy: maya,
      toolId: "tool_0199e5c2-7f3a-7b4c-8d5e-0000000000e1",
      toolName: "GitHub",
      operation: "list_issues",
      args: {},
      expiresAt: "2026-10-27T14:02:00.000Z",
      accountOwner: maya,
      needsAccount,
    },
  };
  expect(RoomEvent.safeParse(request).success).toBe(accepted);
});

// fails if: an interruption cannot say whether the Tool was called, or says it with anything but a boolean (#493)
it.each([
  [{}, true],
  [{ toolCalled: true }, true],
  [{ toolCalled: false }, true],
  [{ toolCalled: "yes" }, false],
])("action.finished with %o is accepted: %s", (extra, accepted) => {
  const event = {
    seq: 4,
    eventId,
    type: "action.finished",
    author: { type: "system" },
    createdAt: "2026-10-26T14:02:00.000Z",
    payload: {
      approvalId: "approval_0199e5c2-7f3a-7b4c-8d5e-0000000000d1",
      runId: "run_0199e5c2-7f3a-7b4c-8d5e-0000000000c1",
      status: "interrupted",
      ...extra,
    },
  };
  expect(RoomEvent.safeParse(event).success).toBe(accepted);
});

describe("the archive in All rooms and in the search of Work (#711)", () => {
  const roomId = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1";
  const message = {
    roomId,
    roomName: "Launch",
    seq: 3,
    author: { type: "user", id: maya, name: "Maya" },
    createdAt: "2026-10-31T10:00:00.000Z",
    snippet: "The mango plan",
  };
  const listed = {
    id: roomId,
    name: "Launch",
    createdAt: "2026-10-31T10:00:00.000Z",
    admins: [],
    memberCount: 1,
    isMember: true,
  };

  // fails if: an answer of an API from before #711 is refused, or reads its Rooms as archived or as the General
  it("an answer without the new fields reads as Rooms neither archived nor the General", () => {
    const search = WorkSearchResponse.parse({ rooms: [{ id: roomId, name: "Launch" }], messages: [message] });
    const all = AllRoomsResponse.parse({ rooms: [listed] });

    expect(search.rooms).toEqual([{ id: roomId, name: "Launch", archived: false }]);
    expect(search.messages.map((each) => each.roomArchived)).toEqual([false]);
    expect(all.rooms.map((room) => [room.archived, room.isDefault])).toEqual([[false, false]]);
  });

  // fails if: the fields an API of #711 answers are lost
  it("an answer with the new fields keeps them", () => {
    const search = WorkSearchResponse.parse({
      rooms: [{ id: roomId, name: "Launch", archived: true }],
      messages: [{ ...message, roomArchived: true }],
    });
    const all = AllRoomsResponse.parse({ rooms: [{ ...listed, isDefault: true }] });

    expect(search.rooms.map((room) => room.archived)).toEqual([true]);
    expect(search.messages.map((each) => each.roomArchived)).toEqual([true]);
    expect(all.rooms.map((room) => room.isDefault)).toEqual([true]);
  });
});

// #757 (ADR-0082): an agent suspended in the Room, and back.

const AGENT = "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1";
const ADA = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e1";
const CAL = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e2";
const PRICING = "collection_0199e5c2-7f3a-7b4c-8d5e-6f708192a3f1";
const agentEvent = (type: string, payload: Record<string, unknown>) => ({
  seq: 3,
  eventId: "0199e5c2-7f3a-7b4c-8d5e-6f708192a4a1",
  type,
  author: { type: "user", id: ADA },
  payload,
  createdAt: "2026-11-01T10:00:00.000Z",
});
const suspension = {
  agentId: AGENT,
  name: "Atlas",
  collections: [{ collectionId: PRICING, name: "Pricing" }],
  userIds: [CAL],
  hiddenCollectionCount: 1,
};

// fails if: the log refuses an agent's suspension or return, or takes one with a payload of another shape
it.each([
  { name: "a suspension", event: agentEvent("agent.suspended", suspension), valid: true },
  { name: "a return", event: agentEvent("agent.reinstated", { agentId: AGENT, name: "Atlas" }), valid: true },
  {
    name: "a suspension without who lacks access",
    event: agentEvent("agent.suspended", { ...suspension, userIds: undefined }),
    valid: false,
  },
  {
    name: "a suspension without what is lacking",
    event: agentEvent("agent.suspended", { ...suspension, collections: undefined }),
    valid: false,
  },
  {
    name: "a suspension naming a Collection without its name",
    event: agentEvent("agent.suspended", { ...suspension, collections: [{ collectionId: PRICING }] }),
    valid: false,
  },
  {
    name: "a suspension naming a person by a Collection's id",
    event: agentEvent("agent.suspended", { ...suspension, userIds: [PRICING] }),
    valid: false,
  },
  { name: "a return with what a suspension says", event: agentEvent("agent.reinstated", suspension), valid: false },
])("$name is read by the log: $valid", ({ event, valid }) => {
  expect(RoomEvent.safeParse(event).success).toBe(valid);
  expect(RoomEventType.options).toContain(event.type);
});

// fails if: an API from before #955 reads a citation as of a Collection's folder, or the field is not kept (#955)
it("a citation's state is of a Collection's folder only when the API says so", () => {
  const state = { number: 1, location: null, deletedAtSource: false, uploadedBy: null };
  const read = (citation: Record<string, unknown>) =>
    CitationStatesResponse.parse({ messages: [{ seq: 2, citations: [citation] }] }).messages[0]?.citations[0];

  expect(read(state)?.inCollectionFolder).toBe(false);
  expect(read({ ...state, inCollectionFolder: true })?.inCollectionFolder).toBe(true);
});

describe("RequestAccessBody (#303, #959)", () => {
  // fails if: the request for a person stops being accepted, with or without the agent that the person keeps out
  it.each([
    ["for the Room's entry", { eventId, userId: maya }],
    ["for an agent", { eventId, userId: maya, agentId: atlas }],
  ])("a request %s is accepted as sent", (_, body) => {
    expect(RequestAccessBody.parse(body)).toEqual(body);
  });

  // fails if: a request without its person, or with an id that is not an agent's, is accepted
  it.each([
    ["without the person", { eventId, agentId: atlas }],
    ["with a person's id as the agent", { eventId, userId: maya, agentId: maya }],
  ])("a request %s is refused", (_, body) => {
    expect(RequestAccessBody.safeParse(body).success).toBe(false);
  });
});
