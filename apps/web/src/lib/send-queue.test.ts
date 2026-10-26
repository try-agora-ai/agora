import type { RoomEvent } from "@agora/contracts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createSendQueue, type Outgoing, type SendAttempt } from "./send-queue.ts";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
});
afterEach(() => {
  vi.useRealTimers();
});

/** The text of a message event; the queue only ever stores messages. */
const textOf = (event: RoomEvent) => ("text" in event.payload ? event.payload.text : event.type);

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
  // "hang": a request that never answers, like one sent on a connection that died without closing.
  const script: Array<SendAttempt | "hang"> = [];
  let online = false;
  let seq = 0;
  return {
    calls,
    willAnswer(...answers: SendAttempt[]) {
      script.push(...answers);
    },
    willHang() {
      script.push("hang");
    },
    online() {
      online = true;
    },
    async send(eventId: string, text: string): Promise<SendAttempt> {
      calls.push({ eventId, text });
      const next = script.shift();
      if (next === "hang") return new Promise<SendAttempt>(() => undefined);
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

  expect(sent.map((event) => [event.seq, textOf(event)])).toEqual([
    [1, "one"],
    [2, "two"],
    [3, "three"],
  ]);
  expect(statuses(now())).toEqual([
    ["one", "sent"],
    ["two", "sent"],
    ["three", "sent"],
  ]);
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
  expect(sent.map((event) => textOf(event))).toEqual(["Hello Bea"]);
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

  expect(sent.map((event) => [event.eventId, textOf(event)])).toEqual([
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

// fails if: a stored message leaves the queue before the log of the Room has it, or stays once the log reaches its seq
it("a stored message stays as sent, is not sent again, and goes once the log of the Room reaches its seq", async () => {
  const net = network();
  const { q, now } = queue(net);
  net.online();
  q.add("Hello Bea");
  await vi.advanceTimersByTimeAsync(30_000);
  expect(statuses(now())).toEqual([["Hello Bea", "sent"]]);
  expect(net.calls).toHaveLength(1);

  // The log may carry the event with an eventId this tab never saw (#450): the seq is the Room's, and it is this message.
  q.confirm(["0199e5c2-7f3a-7b4c-8d5e-000000000009"], [1]);

  expect(now()).toEqual([]);
});

// fails if: giving up on a message also fails the one before it that the API already stored, so Try again posts it again
it("when the next message is given up on, a stored message waiting for the log stays sent and Try again does not post it", async () => {
  const net = network();
  const { q, now } = queue(net);
  const first = q.add("one");
  // The first attempt went offline; the second one is stored.
  net.willAnswer({ kind: "sent", event: stored(first, "one", 1) });
  await vi.advanceTimersByTimeAsync(1_000);
  expect(statuses(now())).toEqual([["one", "sent"]]);
  const second = q.add("two");
  await vi.advanceTimersByTimeAsync(30_000);
  expect(statuses(now())).toEqual([
    ["one", "sent"],
    ["two", "failed"],
  ]);

  net.online();
  const calls = net.calls.length;
  q.retry(second);
  await vi.advanceTimersByTimeAsync(0);

  expect(net.calls.slice(calls)).toEqual([{ eventId: second, text: "two" }]);
  expect(statuses(now())).toEqual([
    ["one", "sent"],
    ["two", "sent"],
  ]);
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
  expect(sent.map((event) => textOf(event))).toEqual(["fine"]);
  expect(statuses(now())).toEqual([["fine", "sent"]]);
});

// fails if: the 30-second limit depends on the request answering, so a request that hangs keeps the message sending
it("a request that never answers does not hold the message: after 30 seconds it shows as not sent", async () => {
  const net = network();
  const { q, now } = queue(net);
  net.willHang();

  q.add("Hello Bea");
  await vi.advanceTimersByTimeAsync(29_000);
  expect(statuses(now())).toEqual([["Hello Bea", "sending"]]);
  await vi.advanceTimersByTimeAsync(2_000);

  expect(statuses(now())).toEqual([["Hello Bea", "failed"]]);
});

// fails if: a request lost with the connection keeps the connection coming back from sending the message again
it("when the connection comes back, a message whose request was lost with the connection is sent again at once", async () => {
  const net = network();
  const { q, sent, now } = queue(net);
  net.willHang();
  const eventId = q.add("Hello Bea");
  await vi.advanceTimersByTimeAsync(0);
  q.connectionLost();
  await vi.advanceTimersByTimeAsync(4_000);

  net.online();
  q.wake();
  await vi.advanceTimersByTimeAsync(0);

  expect(net.calls).toEqual([
    { eventId, text: "Hello Bea" },
    { eventId, text: "Hello Bea" },
  ]);
  expect(sent.map((event) => textOf(event))).toEqual(["Hello Bea"]);
  expect(statuses(now())).toEqual([["Hello Bea", "sent"]]);
});

// fails if: a message written while the connection was down, whose request hangs, is not sent again when it comes back
it("a message written while the connection is down, whose request never answers, is sent again when the connection comes back", async () => {
  const net = network();
  const { q, sent, now } = queue(net);
  q.connectionLost();
  net.willHang();
  const eventId = q.add("Hello Bea");
  await vi.advanceTimersByTimeAsync(4_000);

  net.online();
  q.wake();
  await vi.advanceTimersByTimeAsync(1_000);

  expect(net.calls).toEqual([
    { eventId, text: "Hello Bea" },
    { eventId, text: "Hello Bea" },
  ]);
  expect(sent.map((event) => textOf(event))).toEqual(["Hello Bea"]);
  expect(statuses(now())).toEqual([["Hello Bea", "sent"]]);
});

// fails if: a healthy request sent while the connection was down is sent a second time when the connection comes back
it("a request sent while the connection is down that answers soon after it comes back is not sent twice", async () => {
  const net = network();
  const reply = Promise.withResolvers<SendAttempt>();
  const send = net.send;
  net.send = (eventId, text) => {
    void send(eventId, text);
    return reply.promise;
  };
  const { q, sent } = queue(net);
  q.connectionLost();
  const eventId = q.add("Hello Bea");
  await vi.advanceTimersByTimeAsync(4_000);

  q.wake();
  await vi.advanceTimersByTimeAsync(500);
  reply.resolve({ kind: "sent", event: stored(eventId, "Hello Bea", 1) });
  await vi.advanceTimersByTimeAsync(5_000);

  expect(net.calls).toEqual([{ eventId, text: "Hello Bea" }]);
  expect(sent.map((event) => textOf(event))).toEqual(["Hello Bea"]);
});

// fails if: "Try again" does nothing because the request that gave up is still hanging
it("Try again after a hanging request gave up sends the message with the same event_id", async () => {
  const net = network();
  const { q, sent, now } = queue(net);
  net.willHang();
  const eventId = q.add("Hello Bea");
  await vi.advanceTimersByTimeAsync(31_000);

  net.online();
  q.retry(eventId);
  await vi.advanceTimersByTimeAsync(0);

  expect(sent.map((event) => [event.eventId, textOf(event)])).toEqual([[eventId, "Hello Bea"]]);
  expect(statuses(now())).toEqual([["Hello Bea", "sent"]]);
});
