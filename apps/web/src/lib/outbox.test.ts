import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { createApiClient } from "./api.ts";
import { forgetOutbox, openOutbox } from "./outbox.ts";
import type { Outgoing, SendAttempt } from "./send-queue.ts";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
});
afterEach(() => {
  vi.useRealTimers();
});

const ROOM_ID = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1";

/** A view of the Room whose sends never get through, and what it was shown. */
function view() {
  const shown: Outgoing[][] = [];
  const sent: string[] = [];
  return {
    shown,
    sent,
    send: async (_eventId: string, text: string): Promise<SendAttempt> => {
      sent.push(text);
      return { kind: "retry" };
    },
    onChange: (outgoing: Outgoing[]) => shown.push(outgoing),
    onSent: () => undefined,
    onRefused: () => undefined,
  };
}

// fails if: a message written before the person lost access to the Room keeps being sent, or shows again when the Room
// opens later in the same tab (#310: the Room is forgotten)
it("a forgotten Room's outbox stops sending what was written and opens again empty", async () => {
  const client = createApiClient({ fetch: fakeApiFetch({}).fetch });
  const first = view();
  const { queue, close } = openOutbox(client, ROOM_ID, first);
  queue.add("The pricing draft is in the doc");
  await vi.advanceTimersByTimeAsync(0);
  close();

  forgetOutbox(client, ROOM_ID);
  await vi.advanceTimersByTimeAsync(10_000);

  expect(first.sent).toEqual(["The pricing draft is in the doc"]);
  const second = view();
  openOutbox(client, ROOM_ID, second);
  expect(second.shown.flat()).toEqual([]);
});
