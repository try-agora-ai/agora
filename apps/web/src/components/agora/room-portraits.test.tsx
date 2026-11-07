import { act, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { fakeRealtime } from "@/testing/fake-event-source.ts";
import { portraitImages } from "@/testing/portrait-images.ts";
import { ROOM_A, USER } from "@/testing/web-fixtures.ts";
import { RoomView } from "./room-view.tsx";

const ATLAS = "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1";
const IRIS = "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d2";
const RUN = "run_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e1";
const at = (seq: number) => ({
  seq,
  eventId: `0199e5c2-7f3a-7b4c-8d5e-${String(seq).padStart(12, "0")}`,
  createdAt: "2026-10-02T10:00:00.000Z",
});

// fails if: the log or either kind of working line loses the agent id, or personal Metis gets a random face
it.each([false, true])(
  "the conversation uses saved faces and preserves personal Metis (personal=%s)",
  async (personal) => {
    portraitImages();
    const live = fakeRealtime();
    const api = fakeApiFetch({
      [`/api/rooms/${ROOM_A.id}/events`]: {
        status: 200,
        body: {
          events: [
            {
              ...at(1),
              type: "message.posted",
              author: { type: "user", id: USER.id },
              payload: { text: "Please summarize." },
            },
            {
              ...at(2),
              type: "message.posted",
              author: { type: "agent", id: ATLAS },
              payload: { text: "Here is the summary.", replyToSeq: 1 },
            },
            {
              ...at(3),
              type: "run.state_changed",
              author: { type: "system" },
              payload: { runId: RUN, agentId: ATLAS, triggerSeq: 1, status: "working" },
            },
          ],
          lastSeq: 3,
        },
      },
    });
    render(
      <RoomView
        client={createApiClient({ fetch: api.fetch })}
        realtime={live.realtime}
        room={{
          ...ROOM_A,
          members: [{ userId: USER.id, name: USER.name, role: "admin" }],
          agents: personal
            ? []
            : [
                { agentId: ATLAS, name: "Atlas", archived: false },
                { agentId: IRIS, name: "Iris", archived: false },
              ],
        }}
        workspaceName="Acme"
        user={USER}
        navigate={() => undefined}
        onSignedOut={() => undefined}
        onRemoved={() => undefined}
        failureText={() => "Unavailable"}
        personal={personal ? { title: "My conversation", onOpenItem: () => undefined } : undefined}
      />,
    );
    const reply = (await screen.findByText("Here is the summary.")).closest("article");
    expect(reply).not.toBeNull();
    await waitFor(() => expect(live.opened.length).toBeGreaterThan(0));
    act(() => live.latest().emit("room.typing", { roomId: ROOM_A.id, typing: [{ type: "agent", id: IRIS }] }));
    const working = await screen.findByRole("status", { name: "Agents working" });
    if (personal) {
      expect(reply).toHaveTextContent("Metis");
      expect(reply?.querySelector("img")).toBeNull();
      expect(within(working).queryAllByRole("presentation")).toHaveLength(0);
    } else {
      expect(reply?.querySelector("img")).toHaveAttribute("src", "/agent-portraits/10.webp");
      await waitFor(() => expect(within(working).getAllByRole("presentation")).toHaveLength(2));
      expect(
        within(working)
          .getAllByRole("presentation")
          .map((image) => image.getAttribute("src")),
      ).toEqual(["/agent-portraits/10.webp", "/agent-portraits/11.webp"]);
    }
  },
);
