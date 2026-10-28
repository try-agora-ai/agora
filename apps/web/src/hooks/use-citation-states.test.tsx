import type { RoomEvent } from "@agora/contracts";
import { act, renderHook, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { expect, it } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { useCitationStates } from "./use-citation-states.ts";

const reply: RoomEvent = {
  seq: 2,
  eventId: "0199e5c2-7f3a-7b4c-8d5e-000000000002",
  type: "message.posted",
  author: { type: "agent", id: "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1" },
  payload: {
    text: "See :cite[1]",
    replyToSeq: 1,
    citations: [
      {
        number: 1,
        documentId: "doc-1",
        dataSourceId: "source",
        sourceKind: "notion",
        title: "Roadmap",
        snippet: "Plan",
        sourceUrl: null,
      },
    ],
  },
  createdAt: "2026-10-02T10:00:00.000Z",
};

// fails if: StrictMode cancels a reading but its deduplication prevents the replacement reading
it("citation readings restart after StrictMode cleanup and stay alive while later events arrive", async () => {
  const held = Promise.withResolvers<{ status: number; body: unknown }>();
  const api = fakeApiFetch({ "/api/rooms/room_a/citations?seqs=2": held.promise });
  const client = createApiClient({ fetch: api.fetch });
  const { result, rerender, unmount } = renderHook(
    ({ events }) => useCitationStates({ client, roomId: "room_a", events }),
    {
      initialProps: { events: [reply] },
      wrapper: StrictMode,
    },
  );
  expect(api.signals.map((signal) => signal.aborted)).toEqual([true, false]);
  await act(async () => undefined);
  rerender({ events: [reply, { ...reply, seq: 3, payload: { text: "Later" } }] });
  expect(api.signals[1]?.aborted).toBe(false);
  expect(api.requests).toHaveLength(2);
  await act(async () => {
    held.resolve({
      status: 200,
      body: {
        messages: [{ seq: 2, citations: [{ number: 1, location: "Wiki", deletedAtSource: false, uploadedBy: null }] }],
      },
    });
  });
  await waitFor(() => expect(result.current.get(2)?.get(1)?.location).toBe("Wiki"));
  unmount();
});
