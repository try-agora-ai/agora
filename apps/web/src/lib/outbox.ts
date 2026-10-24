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
  const queue = createSendQueue({
    // While the Room is closed, it keeps sending with how the last open view sent.
    send: (eventId, text, mentions) => view.send(eventId, text, mentions),
    onChange: (next) => {
      outgoing = next;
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
    queue,
    show(next: OutboxView) {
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
