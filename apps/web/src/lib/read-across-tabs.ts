/**
 * #496: a read is the person's, not the tab's. A read the API took is told to the person's other tabs in this browser,
 * which read their list again; only the Room's public id crosses, never what was written in it.
 */
export function openReadChannel(userId: string, workspaceId: string, onReadElsewhere: () => void) {
  // One channel per tab, to tell and to hear: a channel never hears what it posted itself.
  const channel = new BroadcastChannel(`agora:room-read:${workspaceId}:${userId}`);
  channel.onmessage = () => onReadElsewhere();
  return {
    tell: (roomId: string) => channel.postMessage({ roomId }),
    close: () => channel.close(),
  };
}
