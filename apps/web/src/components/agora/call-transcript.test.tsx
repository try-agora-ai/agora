import type { RoomEvent } from "@agora/contracts";
import { screen, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { NO_ROOMS, ROOM_A, renderApp, roomDetail, SIGNED_IN, USER } from "@/testing/render-app.tsx";

// #1043: what is said in a Google Meet call reaches the Room as `call.utterance` events, one per line spoken.

const CALL_1 = "call_0199e5c2-7f3a-7b4c-8d5e-000000000001";
const CALL_2 = "call_0199e5c2-7f3a-7b4c-8d5e-000000000002";
const AGENT = "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b9";
const at = "2026-10-02T10:00:00.000Z";
const eventId = (seq: number) => `0199e5c2-7f3a-7b4c-8d5e-${seq.toString().padStart(12, "0")}`;
const utterance = (seq: number, callId: string, name: string, text: string): RoomEvent => ({
  seq,
  eventId: eventId(seq),
  type: "call.utterance",
  author: { type: "system" },
  payload: { callId, speaker: { name }, text, durationMs: 1200 },
  createdAt: at,
});
const reply = (seq: number, text: string): RoomEvent => ({
  seq,
  eventId: eventId(seq),
  type: "message.posted",
  author: { type: "agent", id: AGENT },
  payload: { text },
  createdAt: at,
});

function openRoom(events: RoomEvent[]) {
  return renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      [`/api/rooms/${ROOM_A.id}`]: roomDetail(ROOM_A),
      [`/api/rooms/${ROOM_A.id}/events`]: { status: 200, body: { events, lastSeq: events.at(-1)?.seq ?? 0 } },
      [`/api/rooms/${ROOM_A.id}/calls/active`]: { status: 200, body: { call: null } },
    },
    `/rooms/${ROOM_A.id}`,
  );
}

const cardLines = (card: HTMLElement) =>
  within(card)
    .getAllByRole("listitem")
    .map((line) => line.textContent);

// fails if: each line spoken gets a card of its own, or the lines lose who said them
it("consecutive lines of a call read as one Call transcript card, by speaker", async () => {
  openRoom([
    utterance(1, CALL_1, USER.name, "Can you summarize the launch plan?"),
    utterance(2, CALL_1, "Grace Hopper", "And the risks too."),
    utterance(3, CALL_1, USER.name, "Thanks."),
  ]);
  const cards = await screen.findAllByRole("region", { name: "Call transcript" });
  expect(cards.map(cardLines)).toEqual([
    ["Ada Lovelace: Can you summarize the launch plan?", "Grace Hopper: And the risks too.", "Ada Lovelace: Thanks."],
  ]);
});

// fails if: an agent's reply is folded into the transcript, or lines of two calls share a card
it("an agent's reply or another call starts a new card, and the reply stays a message", async () => {
  openRoom([
    utterance(1, CALL_1, USER.name, "What is the deadline?"),
    reply(2, "The launch is on Friday."),
    utterance(3, CALL_1, USER.name, "Great."),
    utterance(4, CALL_2, USER.name, "New call here."),
  ]);
  const cards = await screen.findAllByRole("region", { name: "Call transcript" });
  expect(cards.map(cardLines)).toEqual([
    ["Ada Lovelace: What is the deadline?"],
    ["Ada Lovelace: Great."],
    ["Ada Lovelace: New call here."],
  ]);
  const conversation = screen.getByRole("log", { name: "Conversation" });
  expect(within(conversation).getAllByRole("article")).toHaveLength(1);
  expect(within(conversation).getByRole("article")).toHaveTextContent("The launch is on Friday.");
});
