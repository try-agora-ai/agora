import { RoomEvent } from "@agora/contracts";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { fakeRealtime } from "@/testing/fake-event-source.ts";
import { RoomView } from "./room-view.tsx";

// ADR-0122: a message to an agent at work goes into its run at the next step. The composer says so and offers "Stop and
// send"; the message the run read says "Read by Atlas".

const USER = {
  id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4",
  name: "Ana Souza",
  email: "ana@example.com",
  photoVersion: null,
};
const AGENT = "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1";
const ROOM = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1";
const RUN = "run_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e1";
const createdAt = "2026-10-02T10:00:00.000Z";
const eventId = (seq: number) => `0199e5c2-7f3a-7b4c-8d5e-${seq.toString().padStart(12, "0")}`;
const message = (seq: number, text: string) => ({
  seq,
  eventId: eventId(seq),
  type: "message.posted",
  author: { type: "user", id: USER.id },
  payload: {
    text,
    mentions: [{ type: "agent", id: AGENT }],
    mentionSpans: [{ start: 0, end: 6, type: "agent", id: AGENT }],
  },
  createdAt,
});
const state = (seq: number, status: string) => ({
  seq,
  eventId: eventId(seq),
  type: "run.state_changed",
  author: { type: "system" },
  payload: { runId: RUN, agentId: AGENT, triggerSeq: 1, status },
  createdAt,
});
const read = (seq: number, messageSeqs: number[]) => ({
  seq,
  eventId: eventId(seq),
  type: "run.messages_read",
  author: { type: "system" },
  payload: { runId: RUN, agentId: AGENT, messageSeqs },
  createdAt,
});

async function open(events: unknown[], routes: Parameters<typeof fakeApiFetch>[0] = {}) {
  const stored = RoomEvent.array().parse(events);
  const reactionSeqs = stored
    .filter((event) => event.type === "message.posted")
    .map((event) => event.seq)
    .join(",");
  const api = fakeApiFetch({
    [`/api/rooms/${ROOM}/reactions?seqs=${reactionSeqs}`]: {
      status: 200,
      body: { lastSeq: stored.at(-1)?.seq ?? 0, reactions: [] },
    },
    [`/api/rooms/${ROOM}/events`]: { status: 200, body: { events, lastSeq: events.length } },
    ...routes,
  });
  const live = fakeRealtime();
  render(
    <RoomView
      navigate={() => undefined}
      client={createApiClient({ fetch: api.fetch })}
      realtime={live.realtime}
      room={{
        id: ROOM,
        name: "launch-plan",
        createdAt,
        members: [{ userId: USER.id, name: USER.name, role: "member", status: "active" }],
        agents: [{ agentId: AGENT, name: "Atlas", archived: false }],
      }}
      user={USER}
      workspaceName="Acme"
      failureText={() => "Could not reach Agora."}
      onSignedOut={() => undefined}
      onRemoved={() => undefined}
    />,
  );
  await waitFor(() => expect(live.opened.length).toBeGreaterThan(0));
  const source = live.latest();
  act(() => source.emit("ready", { rooms: [] }));
  await screen.findAllByTestId("message-text");
  return { source, api };
}

const write = (text: string) =>
  fireEvent.change(screen.getByRole("textbox", { name: "Message" }), { target: { value: text } });

// fails if: the composer does not tell that a message to an agent at work goes into its run, or tells it of an agent
// that is not working
it("a draft to an agent at work says it will read it at the next step, and offers Stop and send", async () => {
  await open([message(1, "@Atlas summarize"), state(2, "queued"), state(3, "working")]);

  write("@Atlas also the Safari bug");

  expect(screen.getByText("Atlas will read this at the next step")).toBeVisible();
  expect(screen.getByRole("button", { name: "Stop and send" })).toBeVisible();
  write("no mention here");
  expect(screen.queryByText("Atlas will read this at the next step")).toBeNull();
});

// fails if: the hint shows while the agent's run only waits in the queue, where a message queues its own request
it("a draft to an agent whose run is only queued says nothing of the next step", async () => {
  await open([message(1, "@Atlas summarize"), state(2, "queued")]);

  write("@Atlas also the Safari bug");

  expect(screen.queryByText("Atlas will read this at the next step")).toBeNull();
  expect(screen.queryByRole("button", { name: "Stop and send" })).toBeNull();
});

// fails if: Stop and send posts the message before the stop went through, posts it without stopping, or not at all
it("Stop and send stops the run first, then sends the message as a fresh request", async () => {
  const { api } = await open([message(1, "@Atlas summarize"), state(2, "queued"), state(3, "working")], {
    [`POST /api/rooms/${ROOM}/runs/${RUN}/stop`]: { status: 202, body: { outcome: "stopped" } },
    [`POST /api/rooms/${ROOM}/messages`]: { status: 201, body: message(4, "@Atlas start over") },
  });
  write("@Atlas start over");

  fireEvent.click(screen.getByRole("button", { name: "Stop and send" }));

  await waitFor(() =>
    expect(api.requests.filter((call) => call.startsWith("POST"))).toEqual([
      `POST /api/rooms/${ROOM}/runs/${RUN}/stop`,
      `POST /api/rooms/${ROOM}/messages`,
    ]),
  );
  expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue("");
});

// fails if: the message the run read does not say so under it, or another message does
it("the message a run read while it worked says Read by Atlas under it, and only that one", async () => {
  await open([
    message(1, "@Atlas summarize"),
    state(2, "queued"),
    state(3, "working"),
    message(4, "@Atlas only mobile"),
    read(5, [4]),
  ]);

  const [request, steer] = screen.getAllByRole("article");
  if (!request || !steer) throw new Error("Missing a message");
  expect(within(steer).getByText("Read by Atlas")).toBeVisible();
  expect(within(request).queryByText("Read by Atlas")).toBeNull();
});
