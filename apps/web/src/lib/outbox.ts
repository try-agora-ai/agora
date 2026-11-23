import type { ProblemCode, RoomEvent } from "@agora/contracts";
import type { ApiClient, MessageParts, RefusedMention } from "./api.ts";
import { createSendQueue, type Outgoing, type SendAttempt } from "./send-queue.ts";

/** What the open Room does with its queue: how to send, and where to show what happens. */
type OutboxView = {
  send: (eventId: string, text: string, mentions?: MessageParts, openedAtSeq?: number) => Promise<SendAttempt>;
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

type Outbox = ReturnType<typeof createOutbox>;

/**
 * #365: the Room read again for the opening of a period: its last seq, or `null` while it cannot be read. Called by every
 * attempt to send what was written in that period, so it reads once and again only after a failure.
 */
type Reading = () => Promise<{ lastSeq: number | undefined } | null>;

// One map per API client, and the client is one per tab: a queue lives as long as the tab, not the open Room.
const outboxes = new WeakMap<ApiClient, Map<string, Outbox>>();

function createOutbox(first: OutboxView, firstOpenedAtSeq: number | undefined) {
  let view = first;
  let shown = true;
  let outgoing: Outgoing[] = [];
  // #310: each opening of the Room's view starts an access period, and what is written in it is of that period. The view
  // opens only once the Room was read, so the period starts as soon as the Room is readable again, before its history
  // answers: nothing the person writes after coming back takes an older one (#3, P5).
  let period = 0;
  // #365: the Room's last seq when the opening of this period read it. Each message goes with the one it was written
  // in, so the API refuses it if the person was suspended after it, whatever this tab learned meanwhile.
  let openedAtSeq: number | undefined | Reading = firstOpenedAtSeq;
  const writtenIn = new Map<string, { period: number; openedAtSeq: number | undefined | Reading }>();
  // #365: the period each reading of the Room opened, so its answer acts on that period and the ones before it only.
  const openedWith = new WeakMap<Reading, number>();
  // #397: the period current once each reading was asked, opened by it or not: its answer changes the view only while
  // no newer period started.
  const askedIn = new WeakMap<Reading, number>();
  /** What is still to be sent of the period `last` or before it; none without a period. */
  const upTo = (last: number | undefined) => {
    if (last === undefined) return [];
    return outgoing
      .filter((message) => (writtenIn.get(message.eventId)?.period ?? last) <= last)
      .map((message) => message.eventId);
  };
  const queue = createSendQueue({
    // While the Room is closed, it keeps sending with how the last open view sent. A message is sent as it is added,
    // before it is in `writtenIn`: then it is of the current period.
    send: async (eventId, text, mentions) => {
      const opening = (writtenIn.get(eventId) ?? { openedAtSeq }).openedAtSeq;
      if (typeof opening !== "function") return view.send(eventId, text, mentions, opening);
      const read = await opening();
      return read ? view.send(eventId, text, mentions, read.lastSeq) : { kind: "retry" };
    },
    onChange: (next) => {
      outgoing = next;
      const left = new Set(next.map((message) => message.eventId));
      for (const eventId of writtenIn.keys()) if (!left.has(eventId)) writtenIn.delete(eventId);
      if (shown) view.onChange(next);
    },
    onSent: (event) => {
      if (shown) view.onSent(event);
    },
    // #1231: a refusal reaches the last view even when hidden, which keeps the message for when the Room opens again.
    onRefused: (message, reason, mention, code, queueLimit) =>
      view.onRefused(message, reason, mention, code, queueLimit),
  });
  return {
    queue: {
      ...queue,
      add(text: string, mentions?: MessageParts): string {
        const eventId = queue.add(text, mentions);
        writtenIn.set(eventId, { period, openedAtSeq });
        return eventId;
      },
    },
    /** The messages written in the access period of `eventId` or before it; none when it is not in this queue. */
    writtenUpTo(eventId: string): string[] {
      return upTo(writtenIn.get(eventId)?.period);
    },
    /** #365: the messages written in the period opened with `read` or before it; none when no period was. */
    openedUpTo(read: Reading): string[] {
      return upTo(openedWith.get(read));
    },
    /**
     * #365: `eventId` was refused as written before a suspension. If it is of the current period, its opening is older
     * than that suspension: what is written from now on is of a new period, sent with the Room read again.
     */
    reopen(eventId: string, read: Reading) {
      if (writtenIn.get(eventId)?.period === period) {
        period += 1;
        openedAtSeq = read;
        openedWith.set(read, period);
      }
      askedIn.set(read, period);
    },
    /** #397: no period started since `read` was asked. */
    isCurrent(read: Reading): boolean {
      return askedIn.get(read) === period;
    },
    show(next: OutboxView, nextOpenedAtSeq: number | undefined) {
      period += 1;
      openedAtSeq = nextOpenedAtSeq;
      view = next;
      shown = true;
      next.onChange(outgoing);
    },
    hide(of: OutboxView) {
      if (view === of) shown = false;
    },
  };
}

/**
 * The send queue of a Room in this tab (#13). It outlives the Room's view: what the person wrote keeps being sent
 * while another Room is open, and shows again, still sending or not sent, when they come back. Call `close` when
 * the view goes away; the queue goes on.
 */
export function openOutbox(client: ApiClient, roomId: string, view: OutboxView, openedAtSeq?: number) {
  let rooms = outboxes.get(client);
  if (!rooms) {
    rooms = new Map();
    outboxes.set(client, rooms);
  }
  let outbox = rooms.get(roomId);
  if (outbox) outbox.show(view, openedAtSeq);
  else {
    outbox = createOutbox(view, openedAtSeq);
    rooms.set(roomId, outbox);
  }
  const opened = outbox;
  return { queue: opened.queue, close: () => opened.hide(view) };
}

/**
 * #310: the person lost access to the Room (#3, P5): what they wrote and the Room did not store is dropped, neither
 * sent later nor shown again if the Room opens once more in this tab.
 */
export function forgetOutbox(client: ApiClient, roomId: string) {
  const rooms = outboxes.get(client);
  rooms?.get(roomId)?.queue.discard();
  rooms?.delete(roomId);
}

/**
 * #310: the Room answered 404 to `eventId`: the person had no access when it was sent; #365: or refused it because
 * they were suspended after the opening it was written in. It goes, with what was written
 * in the same access period or before it; what was written after access came back stays and is sent. A late answer
 * to a message of a queue already forgotten finds nothing here and drops nothing.
 */
export function forgetWrittenUpTo(client: ApiClient, roomId: string, eventId: string) {
  const outbox = outboxes.get(client)?.get(roomId);
  outbox?.queue.drop(outbox.writtenUpTo(eventId));
}

/**
 * #365: the Room read again with `read` answered 404: the person had no access when it was read. What was written in
 * the period that reading opened goes, with what was written before it; what was written after the Room opened again
 * stays and is sent. A reading that opened no period, or of a queue already forgotten, drops nothing.
 */
export function forgetOpenedUpTo(client: ApiClient, roomId: string, read: Reading) {
  const outbox = outboxes.get(client)?.get(roomId);
  outbox?.queue.drop(outbox.openedUpTo(read));
}

/**
 * #365: the API refused `eventId` because the person was suspended after the opening it was written in, and is back:
 * the open Room reads itself again, and what is written next goes with that reading instead of the old one. Call it
 * before `forgetWrittenUpTo`, while `eventId` is still in the queue.
 */
export function reopenOutbox(client: ApiClient, roomId: string, eventId: string, read: Reading) {
  outboxes.get(client)?.get(roomId)?.reopen(eventId, read);
}

/**
 * #397: whether the Room read again with `read` is still of the current access period. An answer to an older reading,
 * as its late 404 once the Room opened again, does not change the open Room.
 */
export function isCurrentReading(client: ApiClient, roomId: string, read: Reading): boolean {
  return outboxes.get(client)?.get(roomId)?.isCurrent(read) ?? false;
}
