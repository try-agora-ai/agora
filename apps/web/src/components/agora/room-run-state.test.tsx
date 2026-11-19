import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { fakeRealtime } from "@/testing/fake-event-source.ts";
import { RoomView } from "./room-view.tsx";

// #18: a run's change of state enters the Room's log; the Room shows a run by its working line and its reply (#19),
// never by these states.

const ADA = {
  id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4",
  name: "Ada Lovelace",
  email: "ada@example.com",
  photoVersion: null,
};
const ROOM_ID = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1";
const ROOM = {
  id: ROOM_ID,
  name: "General",
  createdAt: "2026-10-02T10:00:00.000Z",
  members: [{ userId: ADA.id, name: ADA.name, role: "admin" as const }],
};

const eventId = (seq: number) => `0199e5c2-7f3a-7b4c-8d5e-${seq.toString().padStart(12, "0")}`;
const runState = (seq: number, status: "queued" | "working" | "done") => ({
  seq,
  eventId: eventId(seq),
  type: "run.state_changed",
  author: { type: "system" },
  payload: {
    runId: "run_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1",
    agentId: "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e1",
    status,
    triggerSeq: 1,
  },
  createdAt: "2026-10-02T10:00:00.000Z",
});

// fails if: a run's state breaks the conversation or shows as a line nobody designed
it("the states of a run in the log leave the conversation with its messages only", async () => {
  const api = fakeApiFetch({
    [`/api/rooms/${ROOM_ID}/events`]: {
      status: 200,
      body: {
        events: [
          {
            seq: 1,
            eventId: eventId(1),
            type: "message.posted",
            author: { type: "user", id: ADA.id },
            payload: { text: "sum it up" },
            createdAt: "2026-10-02T10:00:00.000Z",
          },
          runState(2, "queued"),
          runState(3, "working"),
          runState(4, "done"),
        ],
        lastSeq: 4,
      },
    },
  });
  render(
    <RoomView
      navigate={() => undefined}
      client={createApiClient({ fetch: api.fetch })}
      realtime={fakeRealtime().realtime}
      room={ROOM}
      workspaceName="Acme"
      user={ADA}
      failureText={() => "Could not reach Agora."}
      onSignedOut={() => undefined}
      onRemoved={() => undefined}
      onRenamed={() => undefined}
    />,
  );

  expect(await screen.findByText("sum it up")).toBeVisible();
  expect(screen.queryByRole("note")).toBeNull();
});

const APPROVAL = "approval_0199e5c2-7f3a-7b4c-8d5e-6f708192a3f1";
const RUN = "run_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1";

// fails if: an approval's events break the conversation or show as a line, before their cards exist (#386, #391)
it("the request for an approval, its decision and its action leave the conversation with its messages only", async () => {
  const at = "2026-10-02T10:00:00.000Z";
  const api = fakeApiFetch({
    [`/api/rooms/${ROOM_ID}/events`]: {
      status: 200,
      body: {
        events: [
          {
            seq: 1,
            eventId: eventId(1),
            type: "message.posted",
            author: { type: "user", id: ADA.id },
            payload: { text: "file the Safari bug" },
            createdAt: at,
          },
          runState(2, "working"),
          {
            seq: 3,
            eventId: eventId(3),
            type: "approval.requested",
            author: { type: "agent", id: "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e1" },
            payload: {
              approvalId: APPROVAL,
              runId: RUN,
              requestedBy: ADA.id,
              toolId: "tool_0199e5c2-7f3a-7b4c-8d5e-6f708192a3f2",
              toolName: "Linear",
              operation: "create_issue",
              args: { title: "Checkout fails on Safari" },
              expiresAt: "2026-10-03T10:00:00.000Z",
            },
            createdAt: at,
          },
          {
            seq: 4,
            eventId: eventId(4),
            type: "approval.approved",
            author: { type: "user", id: ADA.id },
            payload: { approvalId: APPROVAL, runId: RUN },
            createdAt: at,
          },
          {
            seq: 5,
            eventId: eventId(5),
            type: "action.finished",
            author: { type: "system" },
            payload: { approvalId: APPROVAL, runId: RUN, status: "executed" },
            createdAt: at,
          },
        ],
        lastSeq: 5,
      },
    },
  });
  render(
    <RoomView
      navigate={() => undefined}
      client={createApiClient({ fetch: api.fetch })}
      realtime={fakeRealtime().realtime}
      room={ROOM}
      workspaceName="Acme"
      user={ADA}
      failureText={() => "Could not reach Agora."}
      onSignedOut={() => undefined}
      onRemoved={() => undefined}
      onRenamed={() => undefined}
    />,
  );

  expect(await screen.findByText("file the Safari bug")).toBeVisible();
  expect(screen.queryByRole("note")).toBeNull();
});
