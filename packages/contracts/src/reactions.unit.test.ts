import { expect, it } from "vitest";
import {
  ChangeReactionBody,
  ReactionEmoji,
  ReactionsQuery,
  ReactionsResponse,
  RoomEvent,
  RoomEventType,
} from "./rooms.ts";

const ID = "0199e5c2-7f3a-7b4c-8d5e-000000000011";
const USER = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e1";
const palette = ["👍", "✅", "👀", "🙏", "💡", "⚠️", "⏳", "🚧", "❓", "👎", "🎉", "❤️", "👋", "😂", "😮", "😢"] as const;
const header = {
  seq: 2,
  eventId: ID,
  type: "reaction.changed",
  author: { type: "user", id: USER },
  createdAt: "2026-11-01T00:00:00.000Z",
};

// fails if: one curated emoji is lost from the write, log event or current projection contract
it.each(palette)("the curated reaction %s survives every public boundary", (emoji) => {
  expect(ReactionEmoji.parse(emoji)).toBe(emoji);
  // ADR-0075: the first parse builds the lazy schema, so this test verifies both author variants.
  expect(
    RoomEvent.safeParse({
      ...header,
      author: { type: "agent", id: "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e1" },
      payload: { messageSeq: 1, emoji: "🙏" },
    }).success,
  ).toBe(true);
  expect(ChangeReactionBody.parse({ eventId: ID, messageSeq: 1, emoji })).toEqual({
    eventId: ID,
    messageSeq: 1,
    emoji,
  });
  expect(RoomEvent.parse({ ...header, payload: { messageSeq: 1, emoji } })).toEqual({
    ...header,
    payload: { messageSeq: 1, emoji },
  });
  expect(ReactionsResponse.parse({ lastSeq: 2, reactions: [{ messageSeq: 1, userId: USER, emoji }] })).toEqual({
    lastSeq: 2,
    reactions: [{ messageSeq: 1, userId: USER, emoji }],
  });
});

// fails if: withdrawal stops being a new nullable event or becomes a null entry in the current projection
it("withdrawal is accepted in the command and log, while an empty projection starts at cursor zero", () => {
  expect(RoomEventType.parse("reaction.changed")).toBe("reaction.changed");
  expect(ChangeReactionBody.parse({ eventId: ID, messageSeq: 1, emoji: null })).toEqual({
    eventId: ID,
    messageSeq: 1,
    emoji: null,
  });
  expect(RoomEvent.parse({ ...header, payload: { messageSeq: 1, emoji: null } })).toEqual({
    ...header,
    payload: { messageSeq: 1, emoji: null },
  });
  expect(ReactionsResponse.parse({ lastSeq: 0, reactions: [] })).toEqual({ lastSeq: 0, reactions: [] });
  expect(
    ReactionsResponse.safeParse({ lastSeq: 2, reactions: [{ messageSeq: 1, userId: USER, emoji: null }] }).success,
  ).toBe(false);
});

// fails if: a command accepts an arbitrary emoji, nonpositive/fractional target, missing field or unknown property
it.each([
  { eventId: ID, messageSeq: 1, emoji: "🔥" },
  { eventId: ID, messageSeq: 0, emoji: "👍" },
  { eventId: ID, messageSeq: -1, emoji: "👍" },
  { eventId: ID, messageSeq: 1.5, emoji: "👍" },
  { messageSeq: 1, emoji: "👍" },
  { eventId: ID, messageSeq: 1 },
  { eventId: ID, messageSeq: 1, emoji: "👍", userId: USER },
])("the write contract refuses malformed input %j", (body) => {
  expect(ChangeReactionBody.safeParse(body).success).toBe(false);
});

// fails if: a reaction uses a forbidden agent emoji, a system author or loses a valid header/target/date
it.each([
  {
    ...header,
    author: { type: "agent", id: "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e1" },
    payload: { messageSeq: 1, emoji: "✅" },
  },
  { ...header, author: { type: "system" }, payload: { messageSeq: 1, emoji: "👍" } },
  { ...header, author: { type: "user", id: ID }, payload: { messageSeq: 1, emoji: "👍" } },
  { ...header, seq: 0, payload: { messageSeq: 1, emoji: "👍" } },
  { ...header, seq: 1.5, payload: { messageSeq: 1, emoji: "👍" } },
  { ...header, eventId: "invalid", payload: { messageSeq: 1, emoji: "👍" } },
  { ...header, payload: { messageSeq: 0, emoji: "👍" } },
  { ...header, payload: { messageSeq: 1.5, emoji: "👍" } },
  { ...header, payload: { messageSeq: 1, emoji: "🔥" } },
  { ...header, payload: { messageSeq: 1, emoji: "👍", feedback: true } },
  { ...header, createdAt: "yesterday", payload: { messageSeq: 1, emoji: "👍" } },
  { ...header, payload: { messageSeq: 1, emoji: "👍" }, extra: true },
])("the log contract refuses an invalid reaction %j", (body) => {
  expect(RoomEvent.safeParse(body).success).toBe(false);
});

// fails if: a projection accepts a missing/negative/fractional cursor, invalid target/person/emoji, or unknown property
it.each([
  { reactions: [] },
  { lastSeq: -1, reactions: [] },
  { lastSeq: 0.5, reactions: [] },
  { lastSeq: 2, reactions: [{ messageSeq: 0, userId: USER, emoji: "👍" }] },
  { lastSeq: 2, reactions: [{ messageSeq: 1.5, userId: USER, emoji: "👍" }] },
  { lastSeq: 2, reactions: [{ messageSeq: 1, userId: ID, emoji: "👍" }] },
  { lastSeq: 2, reactions: [{ messageSeq: 1, userId: USER, emoji: "🔥" }] },
  { lastSeq: 2, reactions: [{ messageSeq: 1, userId: USER, emoji: "👍", name: "Ada" }] },
  { lastSeq: 2, reactions: [], extra: true },
])("the snapshot contract refuses malformed data %j", (body) => {
  expect(ReactionsResponse.safeParse(body).success).toBe(false);
});

// fails if: the snapshot query loses a requested sequence or allows an unbounded/invalid batch
it("the query parses one through fifty positive message sequences", () => {
  expect(ReactionsQuery.parse({ seqs: "1,2,50" })).toEqual({ seqs: [1, 2, 50] });
  expect(ReactionsQuery.parse({ seqs: "1" })).toEqual({ seqs: [1] });
  expect(
    ReactionsQuery.safeParse({ seqs: Array.from({ length: 50 }, (_, index) => index + 1).join(",") }).success,
  ).toBe(true);
  expect(
    ReactionsQuery.safeParse({ seqs: Array.from({ length: 51 }, (_, index) => index + 1).join(",") }).success,
  ).toBe(false);
  for (const seqs of ["", "0", "-1", "1.5", "not-a-seq"])
    expect(ReactionsQuery.safeParse({ seqs }).success).toBe(false);
});

// fails if: an agent reaction is rejected or loses its identity in a snapshot
it.each(["👍", "🙏", "🎉", "👋"])("an agent may react with %s", (emoji) => {
  const agentId = "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e1";
  const event = { ...header, author: { type: "agent", id: agentId }, payload: { messageSeq: 1, emoji } };
  expect(RoomEvent.safeParse(event).success).toBe(true);
  const snapshot = { lastSeq: 2, reactions: [{ messageSeq: 1, agentId, emoji }] };
  expect(ReactionsResponse.safeParse(snapshot).success).toBe(true);
});
