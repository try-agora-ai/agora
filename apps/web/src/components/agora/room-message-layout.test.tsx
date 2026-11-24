import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { fakeRealtime } from "@/testing/fake-event-source.ts";
import { applyAppStyles } from "@/testing/styles.ts";
import { RoomView } from "./room-view.tsx";

beforeEach(() => vi.stubEnv("TZ", "America/Sao_Paulo"));
afterEach(() => vi.useRealTimers());

const ADA = {
  id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4",
  name: "Ada Lovelace",
  email: "ada@example.com",
  photoVersion: null,
};
const BEA = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b6";
const ATLAS = "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1";
const ROOM = {
  id: "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1",
  name: "Weekly sync",
  createdAt: "2026-10-02T10:00:00Z",
  members: [
    { userId: ADA.id, name: ADA.name, role: "admin" as const },
    { userId: BEA, name: ADA.name, role: "member" as const },
  ],
  agents: [{ agentId: ATLAS, name: "Atlas", archived: false }],
};
const message = (seq: number, id: string, createdAt: string) => ({
  seq,
  eventId: `0199e5c2-7f3a-7b4c-8d5e-${String(seq).padStart(12, "0")}`,
  type: "message.posted",
  author: { type: id === ATLAS ? "agent" : "user", id },
  payload: { text: `Message ${seq}` },
  createdAt,
});
function openRoom(
  events: unknown[],
  extra: Parameters<typeof fakeApiFetch>[0] = {},
  lastSeq = events.length,
  user = ADA,
) {
  applyAppStyles();
  const live = fakeRealtime();
  const api = fakeApiFetch({
    [`/api/rooms/${ROOM.id}/events`]: { status: 200, body: { events, lastSeq } },
    ...extra,
  });
  render(
    <RoomView
      navigate={() => undefined}
      client={createApiClient({ fetch: api.fetch })}
      realtime={live.realtime}
      room={ROOM}
      workspaceName="Acme"
      user={user}
      failureText={() => "Could not reach Agora."}
      onSignedOut={() => undefined}
      onRemoved={() => undefined}
    />,
  );
  return { live, api };
}
const articles = () => Array.from(screen.getByRole("log", { name: "Conversation" }).querySelectorAll("article"));
const headerPosition = (article: HTMLElement) =>
  getComputedStyle(within(article).getByText(ADA.name).closest("div") ?? article).position;

// fails if: consecutive messages repeat the visible header or lose accessible authorship and individual anchors
it("a person's consecutive messages within two minutes share a visual header and keep each author and anchor", async () => {
  openRoom([message(1, ADA.id, "2026-10-02T10:00:00Z"), message(2, ADA.id, "2026-10-02T10:02:00Z")]);
  await screen.findByText("Message 2");
  expect(articles().map(headerPosition)).toEqual(["static", "absolute"]);
  expect(articles().map((article) => article.dataset.seq)).toEqual(["1", "2"]);
  expect(articles()[1]).toHaveAttribute("data-continuation", "true");
  // Same 4px between the bubbles, with the room for a focus ring inside the line, which clips its paint (index.css).
  expect(articles().map((article) => getComputedStyle(article).marginTop)).toEqual(["0", "calc(var(--spacing) * -5)"]);
  expect(articles().map((article) => getComputedStyle(article).paddingTop)).toEqual(["0", "var(--spacing)"]);
  expect(articles().map((article) => article.querySelectorAll('[data-slot="avatar"]').length)).toEqual([0, 0]);
  expect(
    within(screen.getByText("Message 2").closest("article") ?? document.body).getByText("You"),
  ).toBeInTheDocument();
  expect(articles()[1]?.querySelector("time")).toHaveAttribute("datetime", "2026-10-02T10:02:00Z");
});

// fails if: equal display names, a gap over two minutes, a day break or an agent merges independent messages
it("identity, elapsed time, day breaks and agent replies start separate visual groups", async () => {
  openRoom([
    message(1, ADA.id, "2026-10-02T10:00:00Z"),
    message(2, BEA, "2026-10-02T10:01:00Z"),
    message(3, BEA, "2026-10-02T10:03:01Z"),
    message(4, BEA, "2026-10-03T02:59:00Z"),
    message(5, BEA, "2026-10-03T03:00:00Z"),
    message(6, ATLAS, "2026-10-03T03:00:10Z"),
    message(7, ATLAS, "2026-10-03T03:00:20Z"),
    message(8, BEA, "2026-10-03T03:00:30Z"),
  ]);
  await screen.findByText("Message 8");
  expect(articles().map((article) => article.dataset.continuation ?? "false")).toEqual([
    "false",
    "false",
    "false",
    "false",
    "false",
    "false",
    "false",
    "false",
  ]);
  expect(screen.getAllByText("Agent")).toHaveLength(2);
});

// fails if: a visible system line or the start of loaded history leaves a person's message without a header
it("a system line and the first loaded event keep complete authorship", async () => {
  openRoom(
    [
      message(50, ADA.id, "2026-10-02T10:00:00Z"),
      {
        seq: 51,
        eventId: "0199e5c2-7f3a-7b4c-8d5e-000000000051",
        type: "room.renamed",
        author: { type: "user", id: ADA.id },
        payload: { name: "New name" },
        createdAt: "2026-10-02T10:00:20Z",
      },
      message(52, ADA.id, "2026-10-02T10:00:30Z"),
    ],
    {},
    52,
  );
  await screen.findByText("Message 52");
  expect(articles().map(headerPosition)).toEqual(["static", "static"]);
});

// fails if: optimistic or failed sends join a settled group and hide their delivery status or retry
it("a failed send keeps its author, time and retry separate from settled messages", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout", "Date"] });
  const { api } = openRoom([message(1, ADA.id, new Date().toISOString())], {
    [`POST /api/rooms/${ROOM.id}/messages`]: new Error("Offline"),
  });
  await screen.findByText("Message 1");
  fireEvent.change(screen.getByRole("textbox", { name: "Message" }), { target: { value: "Confirm the plan" } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await waitFor(() => expect(api.requests).toContain(`POST /api/rooms/${ROOM.id}/messages`));
  await act(() => vi.advanceTimersByTimeAsync(30_000));
  await screen.findByText("Not sent");
  expect(articles().map(headerPosition)).toEqual(["static", "static"]);
  expect(
    within(screen.getByText("Confirm the plan").closest("article") ?? document.body).getByRole("button", {
      name: "Try again",
    }),
  ).toBeVisible();
  expect(articles()[1]?.querySelector("time")).toBeInTheDocument();
});

// fails if: adding older history changes the memoized first header without recalculating its grouping
it("loading earlier messages updates the first visible continuation while retaining every anchor", async () => {
  openRoom(
    [message(51, ADA.id, "2026-10-02T10:01:00Z")],
    {
      [`/api/rooms/${ROOM.id}/events?before=51`]: {
        status: 200,
        body: { events: [message(50, ADA.id, "2026-10-02T10:00:00Z")], lastSeq: 51 },
      },
    },
    51,
  );
  await screen.findByText("Message 51");
  expect(headerPosition(screen.getByText("Message 51").closest("article") ?? document.body)).toBe("static");
  fireEvent.scroll(screen.getByRole("log", { name: "Conversation" }));
  await screen.findByText("Message 50");
  expect(articles().map(headerPosition)).toEqual(["static", "absolute"]);
  expect(articles().map((article) => article.dataset.seq)).toEqual(["50", "51"]);
});

// fails if: the side follows anything but who is reading, or a person's or an agent's message leaves the left axis
it.each([
  { reader: ADA, name: "Ada", sides: ["flex-end", "normal", "normal"] },
  { reader: { ...ADA, id: BEA }, name: "Bea", sides: ["normal", "flex-end", "normal"] },
])("$name sees only their own messages at the end", async ({ reader, sides }) => {
  openRoom(
    [
      message(1, ADA.id, "2026-10-02T10:00:00Z"),
      message(2, BEA, "2026-10-02T10:01:00Z"),
      message(3, ATLAS, "2026-10-02T10:02:00Z"),
    ],
    {},
    3,
    reader,
  );
  await screen.findByText("Message 3");
  expect(articles().map((article) => getComputedStyle(article).justifyContent || "normal")).toEqual(sides);
});

// fails if: another person's group repeats its avatar, or loses the one that opens it
it("another person's consecutive messages show one avatar, on the left", async () => {
  openRoom([message(1, BEA, "2026-10-02T10:00:00Z"), message(2, BEA, "2026-10-02T10:02:00Z")]);
  await screen.findByText("Message 2");
  expect(articles().map((article) => article.querySelectorAll('[data-slot="avatar"]').length)).toEqual([1, 0]);
});

// fails if: the conversation shows a scrollbar in either engine, stops being a scroller, or the bar goes elsewhere too
it("only the conversation hides its scrollbar, in Firefox's and in Chrome's way, and it still scrolls", async () => {
  openRoom([message(1, ADA.id, "2026-10-02T10:00:00Z")]);
  await screen.findByText("Message 1");
  const log = screen.getByRole("log", { name: "Conversation" });
  expect(getComputedStyle(log).overflowY).toBe("auto");
  expect(document.querySelectorAll("[data-no-scrollbar]")).toHaveLength(1);
  expect(log).toHaveAttribute("data-no-scrollbar");
  const rules = Array.from(document.querySelector<HTMLStyleElement>("style[data-app-styles]")?.sheet?.cssRules ?? []);
  const declared = (selector: string, property: string) =>
    rules
      .find((rule): rule is CSSStyleRule => rule instanceof CSSStyleRule && rule.selectorText === selector)
      ?.style.getPropertyValue(property);
  expect(declared("[data-no-scrollbar]", "scrollbar-width")).toBe("none");
  expect(declared("[data-no-scrollbar]::-webkit-scrollbar", "display")).toBe("none");
});
