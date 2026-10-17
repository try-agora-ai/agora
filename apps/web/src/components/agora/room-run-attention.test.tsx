import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { fakeRealtime } from "@/testing/fake-event-source.ts";
import { RoomView } from "./room-view.tsx";

// #20: a run that stopped at a limit or failed posts nothing; the Room shows a line of it, for everyone, until who
// asked or an admin dismisses it (pen.dev Conversation / Working line, State=Stopped|Failed, #176).

const ADA = { id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4", name: "Ada Lovelace", email: "ada@example.com" };
const BEA = { id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b5", name: "Bea Ortiz", email: "bea@example.com" };
const ATLAS = "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e1";
const RUN = "run_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1";
const ROOM_ID = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1";
const ROOM = {
  id: ROOM_ID,
  name: "General",
  createdAt: "2026-10-02T10:00:00.000Z",
  members: [
    { userId: ADA.id, name: ADA.name, role: "admin" as const },
    { userId: BEA.id, name: BEA.name, role: "member" as const },
  ],
  agents: [{ agentId: ATLAS, name: "Atlas", archived: false }],
};

const eventId = (seq: number) => `0199e5c2-7f3a-7b4c-8d5e-${seq.toString().padStart(12, "0")}`;
const at = "2026-10-02T10:00:00.000Z";
const request = {
  seq: 1,
  eventId: eventId(1),
  type: "message.posted",
  author: { type: "user", id: BEA.id },
  payload: { text: "O Atlas pode resumir os riscos?" },
  createdAt: at,
};
const failed = {
  seq: 2,
  eventId: eventId(2),
  type: "run.state_changed",
  author: { type: "system" },
  payload: {
    runId: RUN,
    agentId: ATLAS,
    triggerSeq: 1,
    status: "failed",
    reason: "model_unavailable",
    requestedBy: BEA.id,
  },
  createdAt: at,
};

function roomOf(viewer: typeof ADA, routes: Parameters<typeof fakeApiFetch>[0]) {
  const api = fakeApiFetch(routes);
  const realtime = fakeRealtime();
  render(
    <RoomView
      client={createApiClient({ fetch: api.fetch })}
      realtime={realtime.realtime}
      room={ROOM}
      workspaceName="Acme"
      user={viewer}
      failureText={() => "Could not reach Agora."}
      onSignedOut={() => undefined}
      onRemoved={() => undefined}
      onRenamed={() => undefined}
    />,
  );
  return api;
}

const noticeLine = () => screen.findByRole("status", { name: "Atlas needs attention" });

// fails if: a failed run shows nothing in the Room, shows the provider's words, reads in the conversation's language
// instead of English, offers to try again, or keeps its line once who asked dismissed it
it("who asked sees the line of a run that failed in plain English, without Try again, and dismisses it", async () => {
  const api = roomOf(BEA, {
    [`/api/rooms/${ROOM_ID}/events`]: { status: 200, body: { events: [request, failed], lastSeq: 2 } },
    [`/api/rooms/${ROOM_ID}/runs/attention`]: {
      status: 200,
      body: { runs: [{ ...failed.payload }] },
    },
    [`POST /api/rooms/${ROOM_ID}/runs/${RUN}/dismiss`]: { status: 204, body: null },
  });

  const line = await noticeLine();

  expect(line).toHaveTextContent("Atlas couldn't finish: the model didn't respond · nothing was posted");
  expect(within(line).queryByRole("button", { name: /try again/i })).toBeNull();
  fireEvent.click(within(line).getByRole("button", { name: "Dismiss" }));
  await waitFor(() => expect(screen.queryByRole("status", { name: "Atlas needs attention" })).toBeNull());
  expect(api.requests).toContain(`POST /api/rooms/${ROOM_ID}/runs/${RUN}/dismiss`);
  expect(api.bodies).toEqual([expect.objectContaining({ eventId: expect.any(String) })]);
});

// fails if: a run that stopped before the page of the log the Room opened with is not shown, or a member who neither
// asked nor is an admin is offered to dismiss it for everyone
it("a run listed as stopped shows its limit to everyone, and Dismiss only to who may", async () => {
  roomOf(BEA, {
    [`/api/rooms/${ROOM_ID}/events`]: { status: 200, body: { events: [], lastSeq: 40 } },
    [`/api/rooms/${ROOM_ID}/runs/attention`]: {
      status: 200,
      body: {
        runs: [
          {
            runId: RUN,
            agentId: ATLAS,
            triggerSeq: 3,
            status: "limit_reached",
            reason: "step_limit",
            requestedBy: ADA.id,
          },
        ],
      },
    },
  });

  const line = await noticeLine();

  expect(line).toHaveTextContent("Atlas stopped at the step limit · nothing was posted");
  expect(within(line).queryByRole("button", { name: "Dismiss" })).toBeNull();
});

// fails if: an admin of the Room who did not ask is not offered to dismiss the line
it("an admin of the Room may dismiss the line of someone else's run", async () => {
  roomOf(ADA, {
    [`/api/rooms/${ROOM_ID}/events`]: { status: 200, body: { events: [request, failed], lastSeq: 2 } },
    [`/api/rooms/${ROOM_ID}/runs/attention`]: { status: 200, body: { runs: [] } },
  });

  const line = await noticeLine();

  expect(within(line).getByRole("button", { name: "Dismiss" })).toBeVisible();
});

// fails if: a dismissal by someone else, which reaches the Room as an event of its log, leaves the line on screen,
// also when the list was read before it
it("a dismissal in the log takes the line away, even when the list still had the run", async () => {
  const dismissed = {
    seq: 3,
    eventId: eventId(3),
    type: "run.dismissed",
    author: { type: "user", id: BEA.id },
    payload: { runId: RUN, agentId: ATLAS },
    createdAt: at,
  };
  roomOf(ADA, {
    [`/api/rooms/${ROOM_ID}/events`]: { status: 200, body: { events: [request, failed, dismissed], lastSeq: 3 } },
    [`/api/rooms/${ROOM_ID}/runs/attention`]: { status: 200, body: { runs: [{ ...failed.payload }] } },
  });

  expect(await screen.findByText("O Atlas pode resumir os riscos?")).toBeVisible();
  expect(screen.queryByRole("status", { name: "Atlas needs attention" })).toBeNull();
});

// fails if: a run cancelled before its agent wrote anything (#37) shows nothing in the Room, an empty message, or a
// line in the conversation's language instead of English; or one cancelled after writing, which posted its text with
// the notice, also gets a line
it("a run cancelled before writing anything shows its line in English, and one that posted its text shows none", async () => {
  const cancelled = (seq: number, runId: string, reason: "nothing_posted" | "partial_posted") => ({
    seq,
    eventId: eventId(seq),
    type: "run.state_changed",
    author: { type: "system" },
    payload: { runId, agentId: ATLAS, triggerSeq: 1, status: "cancelled", reason, requestedBy: BEA.id },
    createdAt: at,
  });
  const other = "run_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d2";
  roomOf(BEA, {
    [`/api/rooms/${ROOM_ID}/events`]: {
      status: 200,
      body: {
        events: [request, cancelled(2, RUN, "nothing_posted"), cancelled(3, other, "partial_posted")],
        lastSeq: 3,
      },
    },
    [`/api/rooms/${ROOM_ID}/runs/attention`]: { status: 200, body: { runs: [] } },
  });

  const line = await noticeLine();

  expect(line).toHaveTextContent("Atlas was stopped before finishing · nothing was posted");
  expect(within(line).getByRole("button", { name: "Dismiss" })).toBeVisible();
  expect(screen.getAllByRole("status", { name: "Atlas needs attention" })).toHaveLength(1);
});
