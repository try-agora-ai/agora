import type { RoomEvent } from "@agora/contracts";
import type { ApiClient, MessageMentions, RefusedMention } from "./api.ts";
import { createSendQueue, type Outgoing, type SendAttempt } from "./send-queue.ts";

/** What the open Room does with its queue: how to send, and where to show what happens. */
type OutboxView = {
  send: (eventId: string, text: string, mentions?: MessageMentions) => Promise<SendAttempt>;
  onChange: (outgoing: Outgoing[]) => void;
  onSent: (event: RoomEvent) => void;
  onRefused: (outgoing: Outgoing, message: string, mention?: RefusedMention) => void;
};

type Outbox = ReturnType<typeof createOutbox>;

// One map per API client, and the client is one per tab: a queue lives as long as the tab, not the open Room.
const outboxes = new WeakMap<ApiClient, Map<string, Outbox>>();

function createOutbox(first: OutboxView) {
  let view = first;
  let shown = true;
  let outgoing: Outgoing[] = [];
  // #310: each opening of the Room's view starts an access period, and what is written in it is of that period. The view
  // opens only once the Room was read, so the period starts as soon as the Room is readable again, before its history
  // answers: nothing the person writes after coming back takes an older one (#3, P5).
  let period = 0;
  const writtenIn = new Map<string, number>();
  const queue = createSendQueue({
    // While the Room is closed, it keeps sending with how the last open view sent.
    send: (eventId, text, mentions) => view.send(eventId, text, mentions),
    onChange: (next) => {
      outgoing = next;
      const left = new Set(next.map((message) => message.eventId));
      for (const eventId of writtenIn.keys()) if (!left.has(eventId)) writtenIn.delete(eventId);
      if (shown) view.onChange(next);
    },
    onSent: (event) => {
      if (shown) view.onSent(event);
    },
    onRefused: (message, reason, mention) => {
      if (shown) view.onRefused(message, reason, mention);
    },
  });
  return {
    queue: {
      ...queue,
      add(text: string, mentions?: MessageMentions): string {
        const eventId = queue.add(text, mentions);
        writtenIn.set(eventId, period);
        return eventId;
      },
    },
    /** The messages written in the access period of `eventId` or before it; none when it is not in this queue. */
    writtenUpTo(eventId: string): string[] {
      const last = writtenIn.get(eventId);
      if (last === undefined) return [];
      return outgoing
        .filter((message) => (writtenIn.get(message.eventId) ?? last) <= last)
        .map((message) => message.eventId);
    },
    show(next: OutboxView) {
      period += 1;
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
export function openOutbox(client: ApiClient, roomId: string, view: OutboxView) {
  let rooms = outboxes.get(client);
  if (!rooms) {
    rooms = new Map();
    outboxes.set(client, rooms);
  }
  let outbox = rooms.get(roomId);
  if (outbox) outbox.show(view);
  else {
    outbox = createOutbox(view);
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
 * #310: the Room answered 404 to `eventId`: the person had no access when it was sent. It goes, with what was written
 * in the same access period or before it; what was written after access came back stays and is sent. A late answer
 * to a message of a queue already forgotten finds nothing here and drops nothing.
 */
export function forgetWrittenUpTo(client: ApiClient, roomId: string, eventId: string) {
  const outbox = outboxes.get(client)?.get(roomId);
  outbox?.queue.drop(outbox.writtenUpTo(eventId));
}
