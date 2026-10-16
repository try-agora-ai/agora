// #15: the server drops more than one typing signal per person and Room every 2 seconds, and forgets the state 5
// seconds after the last one.
const SIGNAL_EVERY_MS = 2_000;

/**
 * Turns the edits of a composer into `typing(room_id)` signals: one when the person starts writing, again at most
 * every 2 seconds while they go on, and an end when the composer is emptied (by hand or by sending). The text never
 * leaves the browser; only that it is being written.
 */
export function createTypingSignal(send: (typing: boolean) => void) {
  let lastSent: number | undefined;
  return {
    changed(draft: string) {
      if (draft.trim() === "") {
        if (lastSent !== undefined) send(false);
        lastSent = undefined;
        return;
      }
      const now = Date.now();
      if (lastSent !== undefined && now - lastSent < SIGNAL_EVERY_MS) return;
      lastSent = now;
      send(true);
    },
  };
}
