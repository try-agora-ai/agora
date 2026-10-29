import { type ApiClient, fetchRoom, fetchRoomEvents } from "./api.ts";
import { loadMarkdown } from "./load-markdown.ts";

/** One opening owns both reads, including when they start before Work's chunk arrives. */
export function startRoomOpening(client: ApiClient, roomId: string, parent: AbortSignal) {
  void loadMarkdown();
  const controller = new AbortController();
  const signal = AbortSignal.any([parent, controller.signal]);
  return {
    roomId,
    controller,
    room: fetchRoom(client, roomId, signal),
    history: fetchRoomEvents(client, roomId, undefined, signal),
  };
}

export type RoomOpening = ReturnType<typeof startRoomOpening>;
