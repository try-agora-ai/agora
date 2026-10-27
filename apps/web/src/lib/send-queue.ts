import type { ProblemCode, RoomEvent } from "@agora/contracts";
import type { MessageMentions, RefusedMention } from "./api.ts";

/** What one attempt to send gave. `retry`: the network or the API failed; `stop`: trying again cannot help now. */
export type SendAttempt =
  | { kind: "sent"; event: RoomEvent }
  | { kind: "retry" }
  | {
      kind: "refused";
      message: string;
      mention?: RefusedMention;
      code?: ProblemCode | undefined;
      queueLimit?: number | undefined;
    }
  | { kind: "stop" };

/**
 * A message of this person not in the Room's log on screen yet: on its way, given up on and waiting for "Try again", or
 * stored by the API and waiting for the log to reach its seq (#450). `writtenAt` is when it was written, so the page can
 * tell a slow send from a quick one.
 */
export type Outgoing = {
  eventId: string;
  text: string;
  status: "sending" | "failed" | "sent";
  writtenAt: number;
  /** The seq the API stored it at, once `sent`. */
  seq?: number;
  /** Who it mentions and where (#17); a message without mentions has none. */
  mentions?: MessageMentions;
};

type Options = {
  send: (eventId: string, text: string, mentions?: MessageMentions) => Promise<SendAttempt>;
  onChange: (outgoing: Outgoing[]) => void;
  onSent: (event: RoomEvent) => void;
  onRefused: (
    outgoing: Outgoing,
    message: string,
    mention?: RefusedMention,
    code?: ProblemCode,
    queueLimit?: number,
  ) => void;
};

// #13: a starting point to calibrate. After this long trying the same message, it shows "Not sent · Try again".
const GIVE_UP_AFTER_MS = 30_000;
const FIRST_WAIT_MS = 1_000;
const LONGEST_WAIT_MS = 8_000;

/**
 * The messages this tab wrote and the Room has not stored yet, sent one at a time in the order they were written
 * (#13). Every attempt of a message carries the `eventId` of its first one, so the API never stores it twice. It
 * lives only in the open tab: a reload drops what was not sent.
 */
export function createSendQueue({ send, onChange, onSent, onRefused }: Options) {
  let outgoing: Outgoing[] = [];
  let busy = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  // When the message at the head started being tried, and how long the next wait is.
  let headSince = 0;
  let wait = FIRST_WAIT_MS;
  // The attempt whose reply counts. Resuming starts a new one without waiting for a request that may never answer.
  let current = 0;
  // The last attempt that was already on its way when the connection dropped: its request may be lost with it.
  let lostWith = 0;
  // While the connection is down, attempts may go out on a network that never answers them.
  let down = false;
  let sentWhileDown = 0;

  const publish = (next: Outgoing[]) => {
    outgoing = next;
    onChange(outgoing);
  };

  const restartHead = () => {
    headSince = Date.now();
    wait = FIRST_WAIT_MS;
  };

  /** The attempt in flight, if any, stops counting: a newer one with the same eventId takes its place. */
  const supersede = () => {
    current += 1;
    busy = false;
    if (timer) clearTimeout(timer);
    timer = undefined;
  };

  /** The reply, or "retry" once the time limit passes: a request that never answers must not hold the message. */
  function sendWithinLimit(head: Outgoing): Promise<SendAttempt> {
    let limit: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<SendAttempt>((resolve) => {
      const left = GIVE_UP_AFTER_MS - (Date.now() - headSince);
      limit = setTimeout(() => resolve({ kind: "retry" }), Math.max(left, 0));
    });
    return Promise.race([send(head.eventId, head.text, head.mentions), timedOut]).finally(() => clearTimeout(limit));
  }

  /** The first message not stored yet: a stored one waits only for the log, and is never sent again. */
  const headOf = () => outgoing.find((message) => message.status !== "sent");

  /**
   * #450: the API stored it, but it stays until the log of the Room confirms it: its event may wait for a gap before it
   * or for the history, and leaving now would take it off the screen meanwhile.
   */
  const markSent = (eventId: string, { seq }: RoomEvent) =>
    publish(outgoing.map((message) => (message.eventId === eventId ? { ...message, status: "sent", seq } : message)));

  async function attempt(): Promise<void> {
    timer = undefined;
    const head = headOf();
    if (busy || !head || head.status !== "sending") return;
    busy = true;
    current += 1;
    const mine = current;
    if (down) sentWhileDown = mine;
    const result = await sendWithinLimit(head);
    if (mine !== current) {
      // Superseded: a newer attempt carries the same eventId. A stored message is still marked sent.
      if (result.kind === "sent") {
        if (outgoing.some((message) => message.eventId === head.eventId)) markSent(head.eventId, result.event);
        onSent(result.event);
      }
      return;
    }
    busy = false;
    // While the request was on its way, the log may have confirmed the message.
    const stillHere = headOf()?.eventId === head.eventId;
    switch (result.kind) {
      case "sent":
        if (stillHere) markSent(head.eventId, result.event);
        onSent(result.event);
        restartHead();
        return attempt();
      case "refused":
        if (stillHere) publish(outgoing.filter((message) => message.eventId !== head.eventId));
        onRefused(head, result.message, result.mention, result.code, result.queueLimit);
        restartHead();
        return attempt();
      case "retry": {
        if (!stillHere) {
          restartHead();
          return attempt();
        }
        const left = GIVE_UP_AFTER_MS - (Date.now() - headSince);
        if (left <= 0) return giveUp();
        timer = setTimeout(() => void attempt(), Math.min(wait, left));
        wait = Math.min(wait * 2, LONGEST_WAIT_MS);
        return;
      }
      case "stop":
        return giveUp();
      default:
        return result satisfies never;
    }
  }

  /** The head is not sent, and so is everything behind it: sending those first would break the order. */
  function giveUp() {
    publish(outgoing.map((message) => (message.status === "sent" ? message : { ...message, status: "failed" })));
  }

  /** Every message not sent goes back to sending, in the order it was written, with a new time limit. */
  function resume() {
    if (outgoing.some((message) => message.status === "failed")) {
      publish(outgoing.map((message) => (message.status === "failed" ? { ...message, status: "sending" } : message)));
    }
    supersede();
    restartHead();
    void attempt();
  }

  return {
    /** Queues a message and returns its `eventId`. Writing a new message also resumes the ones not sent before it. */
    add(text: string, mentions?: MessageMentions): string {
      const eventId = crypto.randomUUID();
      const idle = headOf() === undefined;
      const message: Outgoing = { eventId, text, status: "sending", writtenAt: Date.now() };
      publish([...outgoing, mentions ? { ...message, mentions } : message]);
      if (idle || outgoing.some((message) => message.status === "failed")) resume();
      return eventId;
    },
    /** "Try again": sends again, with the same `eventId`s, every message not sent, in order. */
    retry(eventId: string) {
      if (outgoing.some((message) => message.eventId === eventId)) resume();
    },
    /** The connection dropped: a request already on its way may never answer. */
    connectionLost() {
      down = true;
      if (busy) lostWith = current;
    },
    /** The connection came back: try now instead of waiting for the next attempt. */
    wake() {
      down = false;
      if (headOf()?.status !== "sending") return;
      if (busy && current > lostWith) {
        // A request sent after the connection came back gets its answer. One sent while it was down may be healthy
        // or may never answer: it gets a moment to answer, then a new attempt with the same eventId takes its place.
        const waiting = current;
        if (waiting > sentWhileDown) return;
        setTimeout(() => {
          if (!busy || current !== waiting) return;
          supersede();
          void attempt();
        }, FIRST_WAIT_MS);
        return;
      }
      supersede();
      void attempt();
    },
    /** #310: the person lost access to the Room: nothing written is sent any more, and nothing waits to be. */
    discard() {
      supersede();
      publish([]);
    },
    /**
     * These messages are in the log of the Room: they stop being sent. A sent message also goes once its seq is in the
     * log, whatever eventId the log carries there: the seq is the Room's, and it holds only that message.
     */
    confirm(eventIds: string[], seqs: number[] = []) {
      const inLog = new Set(seqs);
      remove([
        ...eventIds,
        ...outgoing
          .filter((message) => message.seq !== undefined && inLog.has(message.seq))
          .map((message) => message.eventId),
      ]);
    },
    /** #310: these messages were written without access to the Room: they go, and the ones behind them are sent. */
    drop: remove,
  };

  function remove(eventIds: string[]) {
    const removed = new Set(eventIds);
    const head = headOf();
    const rest = outgoing.filter((message) => !removed.has(message.eventId));
    if (rest.length === outgoing.length) return;
    publish(rest);
    if (head && removed.has(head.eventId)) resume();
  }
}
