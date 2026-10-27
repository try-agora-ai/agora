import { fromPublicId } from "@agora/contracts";
import { z } from "zod";

/**
 * #496: a read is the person's, not the tab's. A read the API took is told to the person's other tabs in this browser,
 * which read their list again; only the Room's public id crosses, never what was written in it.
 */
export function openReadChannel(userId: string, workspaceId: string, onReadElsewhere: (roomId: string) => void) {
  // The name keeps other people and workspaces signed in on the browser off the channel; the check of what arrives
  // keeps off any sender that is not this function, or a name that stopped being unique.
  const ReadTold = z.strictObject({
    userId: z.literal(userId),
    workspaceId: z.literal(workspaceId),
    roomId: z.string().refine((id) => fromPublicId("room", id) !== undefined),
  });
  // One channel per tab, to tell and to hear: a channel never hears what it posted itself.
  const channel = new BroadcastChannel(`agora:room-read:${workspaceId}:${userId}`);
  channel.onmessage = (event: MessageEvent<unknown>) => {
    const told = ReadTold.safeParse(event.data);
    if (told.success) onReadElsewhere(told.data.roomId);
  };
  return {
    tell: (roomId: string) => channel.postMessage({ userId, workspaceId, roomId }),
    close: () => channel.close(),
  };
}
