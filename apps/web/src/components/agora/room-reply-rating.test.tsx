import type { RoomEvent } from "@agora/contracts";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ComponentProps } from "react";
import { expect, it } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { createLiveRoom } from "@/lib/live-room.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { USER } from "@/testing/web-fixtures.ts";
import { RoomConversation } from "./room-conversation.tsx";

// Launch pack: a member rates an agent's reply from the conversation; a reader is never offered it.

type Props = ComponentProps<typeof RoomConversation>;
const ROOM = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1";
const BEA = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b7";
const AGENT = "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3a1";
const message: RoomEvent = {
  seq: 1,
  eventId: "0199e5c2-7f3a-7b4c-8d5e-000000000001",
  type: "message.posted",
  author: { type: "agent", id: AGENT },
  payload: { text: "We launch in January." },
  createdAt: "2026-10-02T10:00:00.000Z",
};

function setup(routes: Parameters<typeof fakeApiFetch>[0], overrides: Partial<Props> = {}) {
  const api = fakeApiFetch(routes);
  const props: Props = {
    client: createApiClient({ fetch: api.fetch }),
    navigate: () => undefined,
    viewer: "member",
    onSignedOut: () => undefined,
    log: {
      events: [message],
      pending: [],
      live: createLiveRoom(),
      history: { kind: "loaded" },
      hasOlder: false,
      loadingOlder: false,
      olderFailed: false,
      loadOlder: async () => undefined,
      newerCounts: new Map(),
      quoted: new Map(),
      fetchQuoted: async () => undefined,
      loadThrough: async () => false,
      send: () => undefined,
      retry: () => undefined,
      retryHistory: async () => undefined,
      record: () => undefined,
      refresh: async () => false,
    },
    runs: new Map(),
    citationStates: new Map(),
    replyRuns: new Map(),
    seeRun: () => undefined,
    roomId: ROOM,
    user: USER,
    roomName: "Launch",
    names: new Map([[BEA, "Bea"]]),
    agentName: () => "Atlas",
    notices: [],
    nameOf: () => undefined,
    emptyPeople: null,
    emptyActions: null,
    stickToBottom: { current: true },
    ...overrides,
  };
  return { api, props, ...render(<RoomConversation {...props} />) };
}

const REACTIONS = `/api/rooms/${ROOM}/reactions?seqs=1`;
const RATINGS = `/api/rooms/${ROOM}/replies/ratings`;

// fails if: the member's own rating is not shown, or a thumbs down from the conversation is not sent for that reply
it("a member sees their rating of a reply and changes it from the conversation", async () => {
  const { api } = setup({
    [REACTIONS]: { status: 200, body: { lastSeq: 1, reactions: [] } },
    [RATINGS]: {
      status: 200,
      body: { ratings: [{ messageSeq: 1, rating: "up", reason: null, note: null, correctionSeq: null }] },
    },
    [`PUT /api/rooms/${ROOM}/replies/1/rating`]: { status: 200, body: { correctionSeq: null } },
  });

  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Good reply" })).toHaveAttribute("aria-pressed", "true"),
  );
  fireEvent.click(screen.getByRole("button", { name: "Bad reply" }));

  expect(await screen.findByText("What was wrong?")).toBeVisible();
  expect(api.bodies).toEqual([{ rating: "down" }]);
  expect(screen.getByRole("button", { name: "Bad reply" })).toHaveAttribute("aria-pressed", "true");
});

// fails if: a reader of the Room is offered a rating, or reads anyone's ratings
it("a reader sees no rating controls and asks for no ratings", async () => {
  const { api } = setup({ [REACTIONS]: { status: 200, body: { lastSeq: 1, reactions: [] } } }, { viewer: "reader" });

  expect(await screen.findByText("We launch in January.")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Good reply" })).toBeNull();
  expect(api.requests.some((request) => request.includes("/replies/"))).toBe(false);
});
