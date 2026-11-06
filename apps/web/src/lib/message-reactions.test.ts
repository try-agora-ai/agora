import type { RoomEvent } from "@agora/contracts";
import { expect, it } from "vitest";
import {
  mergeReactionSnapshot,
  type ReactionSnapshot,
  reactionPages,
  reactionProjection,
  reactionsFor,
  shouldReadReactionHistory,
} from "./message-reactions.ts";

const ADA = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e1";
const BEA = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e2";
const event = (seq: number, messageSeq: number, userId: string, emoji: "👍" | "✅" | "👀" | null): RoomEvent => ({
  seq,
  eventId: `0199e5c2-7f3a-7b4c-8d5e-${seq.toString().padStart(12, "0")}`,
  type: "reaction.changed",
  author: { type: "user", id: userId },
  payload: { messageSeq, emoji },
  createdAt: "2026-11-01T00:00:00.000Z",
});

// fails if: an empty request produces a page, or a partial/exact page is truncated or duplicated
it("snapshot pages have at most 50 sequences and include every requested message once", () => {
  expect(reactionPages([])).toEqual([]);
  expect(reactionPages([1, 2])).toEqual([[1, 2]]);
  const seqs = Array.from({ length: 101 }, (_, index) => index + 1);
  const pages = reactionPages(seqs);
  expect(pages.map((page) => page.length)).toEqual([50, 50, 1]);
  expect(pages[0]?.[0]).toBe(1);
  expect(pages[0]?.[49]).toBe(50);
  expect(pages[1]?.[0]).toBe(51);
  expect(pages[1]?.[49]).toBe(100);
  expect(pages[2]).toEqual([101]);
  expect(pages.flat()).toEqual(seqs);
  expect(reactionPages(seqs.slice(0, 50))).toHaveLength(1);
});

// fails if: an older snapshot wins, a matching cursor is discarded, or one message gets another one's rows
it("snapshots replace only their requested messages at a matching or greater cursor", () => {
  const snapshots = new Map<number, ReactionSnapshot>([
    [1, { lastSeq: 12, reactions: [{ messageSeq: 1, userId: ADA, emoji: "👍" }] }],
    [2, { lastSeq: 8, reactions: [{ messageSeq: 2, userId: BEA, emoji: "👀" }] }],
  ]);
  const rows = [
    { messageSeq: 1, userId: ADA, emoji: "✅" as const },
    { messageSeq: 2, userId: BEA, emoji: "👍" as const },
    { messageSeq: 3, userId: ADA, emoji: "👀" as const },
  ];
  const merged = mergeReactionSnapshot(snapshots, [1, 2, 3], { lastSeq: 10, reactions: rows });
  expect([...merged]).toEqual([
    [1, { lastSeq: 12, reactions: [{ messageSeq: 1, userId: ADA, emoji: "👍" }] }],
    [2, { lastSeq: 10, reactions: [{ messageSeq: 2, userId: BEA, emoji: "👍" }] }],
    [3, { lastSeq: 10, reactions: [{ messageSeq: 3, userId: ADA, emoji: "👀" }] }],
  ]);
  expect(mergeReactionSnapshot(merged, [1], { lastSeq: 12, reactions: rows }).get(1)).toEqual({
    lastSeq: 12,
    reactions: [{ messageSeq: 1, userId: ADA, emoji: "✅" }],
  });
  expect(mergeReactionSnapshot(merged, [1], { lastSeq: 13, reactions: [] }).get(1)).toEqual({
    lastSeq: 13,
    reactions: [],
  });
  expect(snapshots.get(2)).toEqual({ lastSeq: 8, reactions: [{ messageSeq: 2, userId: BEA, emoji: "👀" }] });
});

// fails if: a confirmed or live change uses arrival order, shares authors across messages, or revives a withdrawn choice
it("out-of-order events replace and withdraw only the same person's choice on the same message", () => {
  const events = [
    event(14, 1, ADA, null),
    event(12, 1, BEA, "👀"),
    event(11, 1, ADA, "👍"),
    event(13, 1, ADA, "✅"),
    event(15, 2, ADA, "✅"),
  ];
  expect([...reactionProjection([1, 2, 3], new Map(), events)]).toEqual([
    [1, [{ messageSeq: 1, userId: BEA, emoji: "👀" }]],
    [2, [{ messageSeq: 2, userId: ADA, emoji: "✅" }]],
    [3, []],
  ]);
  expect(events.map((event) => event.seq)).toEqual([14, 12, 11, 13, 15]);
});

// fails if: changes already included in a snapshot (including its cursor) are applied again, or other event types leak in
it("each snapshot's cursor fences its message independently and system/message events change no reaction", () => {
  const snapshots = new Map<number, ReactionSnapshot>([
    [1, { lastSeq: 12, reactions: [{ messageSeq: 1, userId: ADA, emoji: "👍" }] }],
  ]);
  const message: RoomEvent = {
    seq: 20,
    eventId: "0199e5c2-7f3a-7b4c-8d5e-000000000020",
    type: "message.posted",
    author: { type: "user", id: ADA },
    payload: { text: "Ready" },
    createdAt: "2026-11-01T00:00:00.000Z",
  };
  const renamed: RoomEvent = {
    ...message,
    type: "room.renamed",
    author: { type: "user", id: ADA },
    payload: { name: "Plan" },
  };
  expect([
    ...reactionProjection([1, 2], snapshots, [
      message,
      renamed,
      event(11, 1, ADA, null),
      event(12, 1, ADA, "✅"),
      event(13, 1, BEA, "👀"),
      event(9, 2, ADA, "✅"),
    ]),
  ]).toEqual([
    [
      1,
      [
        { messageSeq: 1, userId: ADA, emoji: "👍" },
        { messageSeq: 1, userId: BEA, emoji: "👀" },
      ],
    ],
    [2, [{ messageSeq: 2, userId: ADA, emoji: "✅" }]],
  ]);
  expect([...reactionProjection([], snapshots, [event(13, 1, BEA, "👀")])]).toEqual([]);
});

// fails if: a message not yet loaded is shown with another message's reactions or as an undefined list
it("reaction lookup returns an empty list until that message has a projection", () => {
  const current = reactionProjection([1], new Map(), [event(11, 1, ADA, "👍")]);
  expect(reactionsFor(current, 1)).toEqual([{ messageSeq: 1, userId: ADA, emoji: "👍" }]);
  expect(reactionsFor(current, 2)).toEqual([]);
});

// fails if: pagination runs while reading/failed/finished, skips an invisible page, or prefetches visible system-only pages
it.each([
  {
    name: "hidden reaction page",
    history: "loaded",
    hasOlder: true,
    loadingOlder: false,
    olderFailed: false,
    events: [event(11, 1, ADA, "👍")],
    expected: true,
  },
  {
    name: "loading history",
    history: "loading",
    hasOlder: true,
    loadingOlder: false,
    olderFailed: false,
    events: [event(11, 1, ADA, "👍")],
    expected: false,
  },
  {
    name: "end of history",
    history: "loaded",
    hasOlder: false,
    loadingOlder: false,
    olderFailed: false,
    events: [event(11, 1, ADA, "👍")],
    expected: false,
  },
  {
    name: "page in flight",
    history: "loaded",
    hasOlder: true,
    loadingOlder: true,
    olderFailed: false,
    events: [event(11, 1, ADA, "👍")],
    expected: false,
  },
  {
    name: "failed page",
    history: "loaded",
    hasOlder: true,
    loadingOlder: false,
    olderFailed: true,
    events: [event(11, 1, ADA, "👍")],
    expected: false,
  },
  {
    name: "empty history",
    history: "loaded",
    hasOlder: true,
    loadingOlder: false,
    olderFailed: false,
    events: [],
    expected: false,
  },
])("$name continues reading=$expected", ({ history, expected, ...page }) => {
  expect(shouldReadReactionHistory({ ...page, history: { kind: history } })).toBe(expected);
});

it("a visible message stops automatic reaction pagination", () => {
  const message: RoomEvent = {
    seq: 1,
    eventId: "0199e5c2-7f3a-7b4c-8d5e-000000000001",
    type: "message.posted",
    author: { type: "user", id: ADA },
    payload: { text: "Ready" },
    createdAt: "2026-11-01T00:00:00.000Z",
  };
  expect(
    shouldReadReactionHistory({
      events: [event(11, 1, ADA, "👍"), message],
      history: { kind: "loaded" },
      hasOlder: true,
      loadingOlder: false,
      olderFailed: false,
    }),
  ).toBe(false);
  const renamed: RoomEvent = {
    ...message,
    type: "room.renamed",
    author: { type: "user", id: ADA },
    payload: { name: "Plan" },
  };
  expect(
    shouldReadReactionHistory({
      events: [renamed],
      history: { kind: "loaded" },
      hasOlder: true,
      loadingOlder: false,
      olderFailed: false,
    }),
  ).toBe(false);
});

// fails if: agent reactions become people or disappear when a snapshot replaces the live log
it("agent reactions retain their identity both live and after reopening", () => {
  const agentId = "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e1";
  const reaction: RoomEvent = {
    seq: 9,
    eventId: "0199e5c2-7f3a-7b4c-8d5e-000000000009",
    type: "reaction.changed",
    author: { type: "agent", id: agentId },
    payload: { messageSeq: 1, emoji: "🙏" },
    createdAt: "2026-11-01T00:00:00.000Z",
  };
  expect(reactionProjection([1], new Map(), [reaction]).get(1)).toEqual([{ messageSeq: 1, agentId, emoji: "🙏" }]);
  const snapshots = mergeReactionSnapshot(new Map(), [1], {
    lastSeq: 9,
    reactions: [{ messageSeq: 1, agentId, emoji: "🙏" }],
  });
  expect(reactionProjection([1], snapshots, []).get(1)).toEqual([{ messageSeq: 1, agentId, emoji: "🙏" }]);
});
