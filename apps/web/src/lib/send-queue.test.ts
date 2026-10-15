import type { RoomEvent } from "@agora/contracts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createSendQueue, type Outgoing, type SendAttempt } from "./send-queue.ts";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
});
afterEach(() => {
  vi.useRealTimers();
});

const stored = (eventId: string, text: string, seq: number): RoomEvent => ({
  seq,
  eventId,
  type: "message.posted",
  author: { type: "user", id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4" },
  payload: { text },
  createdAt: "2026-10-02T10:00:00.000Z",
});

/** A network the test controls: scripted answers first; then offline, or storing what it receives once online. */
function network() {
  const calls: Array<{ eventId: string; text: string }> = [];
  const script: SendAttempt[] = [];
  let online = false;
  let seq = 0;
  return {
    calls,
    willAnswer(...answers: SendAttempt[]) {
      script.push(...answers);
    },
    online() {
      online = true;
    },
    async send(eventId: string, text: string): Promise<SendAttempt> {
      calls.push({ eventId, text });
      const next = script.shift();
      if (next) return next;
      if (!online) return { kind: "retry" };
      seq += 1;
      return { kind: "sent", event: stored(eventId, text, seq) };
    },
  };
}

function queue(net: ReturnType<typeof network>) {
  const changes: Outgoing[][] = [];
  const sent: RoomEvent[] = [];
  const refused: string[] = [];
  const q = createSendQueue({
    send: net.send,
    onChange: (outgoing) => changes.push(outgoing),
    onSent: (event) => sent.push(event),
    onRefused: (_outgoing, message) => refused.push(message),
  });
  return { q, sent, refused, now: () => changes.at(-1) ?? [] };
}

const statuses = (outgoing: Outgoing[]) => outgoing.map((message) => [message.text, message.status]);

// fails if: a message sent offline is lost, changes event_id between attempts, or never gives up
it("offline, a message stays sending with the same event_id on every attempt, and is not sent after 30 seconds", async () => {
  const net = network();
  const { q, now } = queue(net);

  q.add("Hello Bea");
  await vi.advanceTimersByTimeAsync(0);
  expect(statuses(now())).toEqual([["Hello Bea", "sending"]]);
  await vi.advanceTimersByTimeAsync(29_000);
  expect(statuses(now())).toEqual([["Hello Bea", "sending"]]);
  await vi.advanceTimersByTimeAsync(1_000);

  expect(statuses(now())).toEqual([["Hello Bea", "failed"]]);
  expect(net.calls.length).toBeGreaterThan(3);
  expect(new Set(net.calls.map((call) => call.eventId)).size).toBe(1);
  const callsWhenFailed = net.calls.length;
  await vi.advanceTimersByTimeAsync(60_000);
  expect(net.calls.length).toBe(callsWhenFailed);
});

// fails if: the waits between attempts do not grow, hammering the API while the network is down
it("the waits between attempts grow", async () => {
  const net = network();
  const at: number[] = [];
  const send = net.send;
  net.send = async (eventId, text) => {
    at.push(Date.now());
    return send(eventId, text);
  };
  const { q } = queue(net);
  const started = Date.now();

  q.add("Hello Bea");
  await vi.advanceTimersByTimeAsync(30_000);

  expect(at.map((time) => time - started).slice(0, 5)).toEqual([0, 1_000, 3_000, 7_000, 15_000]);
});

// fails if: messages written offline are stored out of order, or several are in flight at once
it("three messages written offline are sent in the order they were written once the network is back", async () => {
  const net = network();
  const { q, sent, now } = queue(net);

  q.add("one");
  q.add("two");
  q.add("three");
  await vi.advanceTimersByTimeAsync(2_000);
  expect(new Set(net.calls.map((call) => call.text))).toEqual(new Set(["one"]));
  net.online();
  q.wake();
  await vi.advanceTimersByTimeAsync(0);

  expect(sent.map((event) => [event.seq, event.payload.text])).toEqual([
    [1, "one"],
    [2, "two"],
    [3, "three"],
  ]);
  expect(now()).toEqual([]);
});

// fails if: the connection coming back does not send at once, leaving the message waiting for the next attempt
it("wake sends at once instead of waiting for the next attempt", async () => {
  const net = network();
  const { q, sent } = queue(net);
  q.add("Hello Bea");
  await vi.advanceTimersByTimeAsync(4_000);
  const before = net.calls.length;

  net.online();
  q.wake();
  await vi.advanceTimersByTimeAsync(0);

  expect(net.calls.length).toBe(before + 1);
  expect(sent.map((event) => event.payload.text)).toEqual(["Hello Bea"]);
});

// fails if: "Try again" sends with a new event_id, or out of order with the other messages not sent
it("Try again sends the messages not sent with their event_ids, in order", async () => {
  const net = network();
  const { q, sent, now } = queue(net);
  const first = q.add("one");
  const second = q.add("two");
  await vi.advanceTimersByTimeAsync(30_000);
  expect(statuses(now())).toEqual([
    ["one", "failed"],
    ["two", "failed"],
  ]);

  net.online();
  q.retry(second);
  await vi.advanceTimersByTimeAsync(0);

  expect(sent.map((event) => [event.eventId, event.payload.text])).toEqual([
    [first, "one"],
    [second, "two"],
  ]);
});

// fails if: a reply lost after the server stored the message leads to a second message with another event_id
it("when the reply is lost, the next attempt reuses the event_id, so the server keeps one message", async () => {
  const net = network();
  const { q, sent } = queue(net);
  net.willAnswer({ kind: "retry" });
  const eventId = q.add("Hello Bea");
  // The server stored it, but the reply never arrived; it answers the retry with the stored message.
  net.willAnswer({ kind: "sent", event: stored(eventId, "Hello Bea", 1) });

  await vi.advanceTimersByTimeAsync(1_000);

  expect(net.calls).toEqual([
    { eventId, text: "Hello Bea" },
    { eventId, text: "Hello Bea" },
  ]);
  expect(sent).toEqual([stored(eventId, "Hello Bea", 1)]);
});

// fails if: a message the log already confirmed stays pending and is sent again
it("a message confirmed by the log of the Room stops being sent", async () => {
  const net = network();
  const { q, now } = queue(net);
  const eventId = q.add("Hello Bea");
  await vi.advanceTimersByTimeAsync(0);

  q.confirm([eventId]);
  const calls = net.calls.length;
  await vi.advanceTimersByTimeAsync(30_000);

  expect(now()).toEqual([]);
  expect(net.calls.length).toBe(calls);
});

// fails if: a refusal is retried forever instead of going back to the person
it("a message the API refuses leaves the queue and the next one is sent", async () => {
  const net = network();
  const { q, sent, refused, now } = queue(net);
  net.willAnswer({ kind: "refused", message: "Use at most 20,000 characters in a message." });
  q.add("too long");
  q.add("fine");
  net.willAnswer({ kind: "sent", event: stored("x", "fine", 1) });

  await vi.advanceTimersByTimeAsync(0);

  expect(refused).toEqual(["Use at most 20,000 characters in a message."]);
  expect(sent.map((event) => event.payload.text)).toEqual(["fine"]);
  expect(now()).toEqual([]);
});
