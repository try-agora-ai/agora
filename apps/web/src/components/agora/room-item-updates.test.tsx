import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { fakeRealtime } from "@/testing/fake-event-source.ts";
import { countRenders } from "@/testing/render-count.ts";
import { RoomView } from "./room-view.tsx";

// #467: each item of the conversation is drawn again only when what it shows changes. These are the changes it shows:
// a request fetched for a quote, a request marked from its quote, the sources opened, a run's label, a decided
// approval, and a name learned from an older page. Each one reaches its item, and only it.

const ADA = {
  id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4",
  name: "Ada Lovelace",
  email: "ada@example.com",
  photoVersion: null,
};
const XAVIER = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b7";
const ATLAS = "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1";
const IRIS = "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d2";
const RUN = "run_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e1";
const APPROVAL = "approval_0199e5c2-7f3a-7b4c-8d5e-6f708192a3f1";
const ROOM_ID = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1";
const ROOM = {
  id: ROOM_ID,
  name: "Launch",
  createdAt: "2026-10-02T10:00:00.000Z",
  members: [{ userId: ADA.id, name: ADA.name, role: "admin" as const }],
  agents: [
    { agentId: ATLAS, name: "Atlas", archived: false },
    { agentId: IRIS, name: "Iris", archived: false },
  ],
};
const EVENTS = `/api/rooms/${ROOM_ID}/events`;
const at = "2026-10-02T10:00:00.000Z";
const envelope = (seq: number) => ({
  seq,
  eventId: `0199e5c2-7f3a-7b4c-8d5e-${seq.toString().padStart(12, "0")}`,
  createdAt: at,
});
const message = (seq: number, text: string) => ({
  ...envelope(seq),
  type: "message.posted",
  author: { type: "user", id: ADA.id },
  payload: { text },
});
const askAtlas = (seq: number) => ({
  ...envelope(seq),
  type: "message.posted",
  author: { type: "user", id: ADA.id },
  payload: {
    text: "@Atlas sum it up",
    mentions: [{ type: "agent", id: ATLAS }],
    mentionSpans: [{ start: 0, end: 6, type: "agent", id: ATLAS }],
  },
});
const reply = (seq: number, replyToSeq: number, extra: object = {}) => ({
  ...envelope(seq),
  type: "message.posted",
  author: { type: "agent", id: ATLAS },
  payload: { text: "Friday.", replyToSeq, ...extra },
});
const runState = (seq: number, status: string) => ({
  ...envelope(seq),
  type: "run.state_changed",
  author: { type: "system" },
  payload: { runId: RUN, agentId: ATLAS, triggerSeq: 1, status },
});
const page = (events: unknown[], lastSeq: number) => ({ status: 200, body: { events, lastSeq } });

beforeEach(() => {
  // jsdom lays nothing out; a quote's click scrolls to its request.
  Element.prototype.scrollIntoView = () => undefined;
});

async function openRoom(routes: Parameters<typeof fakeApiFetch>[0]) {
  const api = fakeApiFetch({
    [`/api/rooms/${ROOM_ID}/knowledge`]: { status: 200, body: { brought: [], required: [] } },
    [`/api/rooms/${ROOM_ID}/collections`]: { status: 200, body: { collections: [] } },
    [`/api/rooms/${ROOM_ID}/runs/attention`]: { status: 200, body: { runs: [] } },
    ...routes,
  });
  const live = fakeRealtime();
  render(
    <RoomView
      navigate={() => undefined}
      client={createApiClient({ fetch: api.fetch })}
      realtime={live.realtime}
      room={ROOM}
      workspaceName="Acme"
      user={ADA}
      failureText={() => "Could not reach Agora."}
      onSignedOut={() => undefined}
      onRemoved={() => undefined}
    />,
  );
  await waitFor(() => expect(live.opened.length).toBeGreaterThan(0));
  const source = live.latest();
  act(() => source.emit("ready", { rooms: [] }));
  const arrives = async (event: { seq: number } & Record<string, unknown>) => {
    act(() => source.emit("room.event", { roomId: ROOM_ID, event }, String(event.seq)));
    await act(async () => undefined);
  };
  return { source, arrives };
}

const agentReply = () =>
  waitFor(() => {
    const article = document.querySelector<HTMLElement>('article[data-actor="agent"]');
    if (!article) throw new Error("no agent reply yet");
    return article;
  });
const quote = () => screen.findByRole("button", { name: /^Go to the request of Ada Lovelace/ });

// fails if: a reply whose request arrives after it never shows the request in its quote
it("a reply's request fetched after the reply shows in its quote", async () => {
  await openRoom({
    [EVENTS]: page([...Array.from({ length: 9 }, (_, i) => message(i + 2, `Message ${i + 2}`)), reply(11, 1)], 11),
    [`${EVENTS}?after=0&limit=1`]: page([message(1, "What ships on Friday?")], 11),
  });

  expect(await quote()).toHaveTextContent("What ships on Friday?");
});

// fails if: the request a quote leads to is not marked
it("clicking a quote marks its request", async () => {
  await openRoom({ [EVENTS]: page([message(1, "What ships on Friday?"), reply(2, 1)], 2) });
  const request = (
    await screen.findByText("What ships on Friday?", { selector: "[data-testid=message-text]" })
  ).closest("article");

  fireEvent.click(await quote());

  await waitFor(() => expect(request).toHaveAttribute("data-highlighted", "true"));
});

// fails if: a reply whose sources are opened does not say so
it("opening a reply's sources marks the reply's button as expanded", async () => {
  const citation = {
    number: 1,
    sourceKind: "notion",
    title: "Roadmap",
    snippet: "We ship on Friday.",
    documentId: "doc-1",
    dataSourceId: "datasource_0199e5c2-7f3a-7b4c-8d5e-6f708192a3a1",
    sourceUrl: "https://www.notion.so/roadmap-1",
  };
  await openRoom({
    [EVENTS]: page(
      [message(1, "What ships on Friday?"), reply(2, 1, { text: "Friday :cite[1].", citations: [citation] })],
      2,
    ),
    [`/api/rooms/${ROOM_ID}/citations?seqs=2`]: { status: 200, body: { messages: [] } },
  });
  const sources = within(await agentReply()).getByRole("button", { name: /source/i });
  expect(sources).toHaveAttribute("aria-expanded", "false");

  fireEvent.click(sources);

  await waitFor(async () =>
    expect(within(await agentReply()).getByRole("button", { name: /source/i })).toHaveAttribute(
      "aria-expanded",
      "true",
    ),
  );
});

// fails if: a run's label keeps its old state, or the run's change draws other messages again
it("a run's label follows its run, and only its message is drawn again", async () => {
  const { arrives } = await openRoom({
    [EVENTS]: page([askAtlas(1), message(2, "Thanks"), message(3, "Later"), runState(4, "queued")], 4),
  });
  expect(await screen.findByText("Queued")).toBeVisible();

  const counter = countRenders();
  await arrives(runState(5, "working"));
  const counted = counter.stop();

  expect(await screen.findByText("is working")).toBeVisible();
  expect(counted.renders.MessageBubble).toBe(1);
});

// fails if: a run waiting for another agent does not say so on the working line
it("the working line says who the agent waits for", async () => {
  const { source } = await openRoom({ [EVENTS]: page([askAtlas(1), runState(2, "working")], 2) });
  expect(await screen.findByText("is working")).toBeVisible();

  act(() =>
    source.emit("room.typing", {
      roomId: ROOM_ID,
      typing: [{ type: "agent", id: ATLAS, step: { kind: "waiting_for_run", elapsedMs: 0, agentId: IRIS } }],
    }),
  );

  expect(await screen.findByText("is waiting for @Iris")).toBeVisible();
});

// fails if: a decided approval keeps showing as pending
it("an approval decided while the Room is open changes its card", async () => {
  const requested = {
    ...envelope(1),
    type: "approval.requested",
    author: { type: "agent", id: ATLAS },
    payload: {
      approvalId: APPROVAL,
      runId: RUN,
      requestedBy: ADA.id,
      toolId: "tool_0199e5c2-7f3a-7b4c-8d5e-6f708192a3f2",
      toolName: "Linear",
      operation: "create_issue",
      args: { title: "Checkout fails on Safari" },
      expiresAt: "2099-10-27T14:02:00.000Z",
    },
  };
  const { arrives } = await openRoom({ [EVENTS]: page([requested], 1) });
  const card = await screen.findByRole("article", { name: "Atlas approval request" });
  expect(card).toHaveAttribute("data-state", "pending");

  await arrives({
    ...envelope(2),
    type: "approval.approved",
    author: { type: "user", id: ADA.id },
    payload: { approvalId: APPROVAL, runId: RUN },
  });

  expect(screen.getByRole("article", { name: "Atlas approval request" })).toHaveAttribute("data-state", "approved");
});

// fails if: a line of the log whose author's name an older page brings keeps saying "Someone"
it("a line of the log takes its author's name once an older page brings it", async () => {
  await openRoom({
    [EVENTS]: page(
      [{ ...envelope(51), type: "room.renamed", author: { type: "user", id: XAVIER }, payload: { name: "Launch" } }],
      51,
    ),
    [`${EVENTS}?before=51`]: page(
      [
        {
          ...envelope(50),
          type: "member.added",
          author: { type: "user", id: ADA.id },
          payload: { userId: XAVIER, name: "Xavier Lima" },
        },
      ],
      51,
    ),
  });
  expect(await screen.findByText("Someone renamed the Room to Launch")).toBeVisible();

  const log = screen.getByRole("log", { name: "Conversation" });
  fireEvent.scroll(log);

  expect(await screen.findByText("Xavier Lima renamed the Room to Launch")).toBeVisible();
});
