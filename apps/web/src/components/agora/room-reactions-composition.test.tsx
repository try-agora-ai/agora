import type { RoomEvent } from "@agora/contracts";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ComponentProps } from "react";
import { expect, it } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { createLiveRoom } from "@/lib/live-room.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { USER } from "@/testing/web-fixtures.ts";
import { RoomConversation } from "./room-conversation.tsx";

type Props = ComponentProps<typeof RoomConversation>;
const ROOM = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1";
const BEA = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b7";
const UNKNOWN = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b8";
const message: RoomEvent = {
  seq: 1,
  eventId: "0199e5c2-7f3a-7b4c-8d5e-000000000001",
  type: "message.posted",
  author: { type: "user", id: USER.id },
  payload: { text: "Ready" },
  createdAt: "2026-10-02T10:00:00.000Z",
};
const changed: RoomEvent = {
  seq: 11,
  eventId: "0199e5c2-7f3a-7b4c-8d5e-000000000011",
  type: "reaction.changed",
  author: { type: "user", id: USER.id },
  payload: { messageSeq: 1, emoji: "👍" },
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

// fails if: editing is offered to a reader or a read-only member, or the default readOnly hides a member's controls
it.each([
  { viewer: "member", readOnly: undefined, editable: true },
  { viewer: "member", readOnly: false, editable: true },
  { viewer: "member", readOnly: true, editable: false },
  { viewer: "reader", readOnly: false, editable: false },
  { viewer: "reader", readOnly: true, editable: false },
] as const)(
  "reaction controls for $viewer and readOnly=$readOnly are editable=$editable",
  async ({ viewer, readOnly, editable }) => {
    setup(
      {
        [`/api/rooms/${ROOM}/reactions?seqs=1`]: {
          status: 200,
          body: { lastSeq: 10, reactions: [{ messageSeq: 1, userId: BEA, emoji: "👍" }] },
        },
      },
      { viewer, readOnly },
    );
    const group = await screen.findByRole("button", { name: "👍 1 reaction. React" });
    // #1304: one in the message's action bar and one beside its reactions, as the message has one.
    expect(screen.queryAllByRole("button", { name: "Add reaction" })).toHaveLength(editable ? 2 : 0);
    if (editable) expect(group).toBeEnabled();
    else expect(group).toBeDisabled();
  },
);

// fails if: a memoized message does not learn its reactions, unknown names are blank, or a chip does not write its target
it("a message learns authors from a snapshot and updates after its own confirmed choice", async () => {
  const held = Promise.withResolvers<{ status: number; body: unknown }>();
  const { api } = setup({
    [`/api/rooms/${ROOM}/reactions?seqs=1`]: held.promise,
    [`POST /api/rooms/${ROOM}/reactions`]: { status: 201, body: changed },
  });
  expect(screen.queryByRole("button", { name: /reaction\. React/ })).toBeNull();
  await act(async () => {
    held.resolve({
      status: 200,
      body: {
        lastSeq: 10,
        reactions: [
          { messageSeq: 1, userId: BEA, emoji: "👍" },
          { messageSeq: 1, userId: UNKNOWN, emoji: "👍" },
        ],
      },
    });
  });
  const group = await screen.findByRole("button", { name: "👍 2 reactions. React" });
  expect(group).toHaveAttribute("title", "Bea, Unknown person");
  fireEvent.click(group);
  expect(await screen.findByRole("button", { name: "👍 3 reactions, including you. Remove reaction" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  expect(api.bodies).toEqual([{ eventId: expect.any(String), messageSeq: 1, emoji: "👍" }]);
  expect(screen.queryByRole("alert")).toBeNull();
});

// fails if: a failed reaction reading has no reachable retry, or retry leaves the failure visible after success
it("a failed reaction snapshot is retried from the conversation", async () => {
  const { api } = setup({
    [`/api/rooms/${ROOM}/reactions?seqs=1`]: [
      new TypeError("offline"),
      { status: 200, body: { lastSeq: 10, reactions: [{ messageSeq: 1, userId: BEA, emoji: "👀" }] } },
    ],
  });
  expect(await screen.findByRole("alert")).toHaveTextContent("Could not load reactions.");
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByRole("button", { name: "👀 1 reaction. React" })).toBeVisible();
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  expect(api.requests).toHaveLength(2);
});

// fails if: a reaction event appears as a system line instead of updating the existing message
it("a live reaction updates the message without adding a line of its own", async () => {
  const { props, rerender } = setup({
    [`/api/rooms/${ROOM}/reactions?seqs=1`]: { status: 200, body: { lastSeq: 1, reactions: [] } },
  });
  expect(screen.getAllByRole("article")).toHaveLength(1);
  rerender(<RoomConversation {...props} log={{ ...props.log, events: [message, changed] }} />);
  expect(await screen.findByRole("button", { name: "👍 1 reaction, including you. Remove reaction" })).toBeVisible();
  expect(screen.getAllByRole("article")).toHaveLength(1);
});

// fails if: the conversation resolves an agent through the people list or hides its reaction on an older message
it("the conversation names the agent independently from people in its reaction snapshot", async () => {
  const agentId = "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3a1";
  setup({
    [`/api/rooms/${ROOM}/reactions?seqs=1`]: {
      status: 200,
      body: {
        lastSeq: 11,
        reactions: [
          { messageSeq: 1, agentId, emoji: "🙏" },
          { messageSeq: 1, userId: BEA, emoji: "👍" },
        ],
      },
    },
  });
  expect(await screen.findByRole("button", { name: "🙏 1 reaction. React" })).toHaveAttribute("title", "Atlas");
  expect(screen.getByRole("button", { name: "👍 1 reaction. React" })).toHaveAttribute("title", "Bea");
  expect(screen.getAllByRole("article")).toHaveLength(1);
});
