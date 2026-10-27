import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { parseAttentionNotice, parseRoomNotice, personChannel } from "./room-channel.ts";

/**
 * Hears, while the person's connection is open, each message that mentions them in any of their Rooms (#17), so the
 * list of Rooms marks it with "@" without being read again. Only the Room's id comes; a lost notice is recovered by
 * the next reading of the list, which computes the mark from Postgres. Returns how to stop hearing.
 */
export async function followMentions(
  deps: Pick<Deps, "redis">,
  auth: AuthContext,
  onMention: (roomId: string) => void,
): Promise<() => Promise<void>> {
  return deps.redis.subscribe(personChannel(auth.userId), (message) => {
    const notice = parseRoomNotice(message);
    if (notice) onMention(notice.roomId);
  });
}

/**
 * #388 (E10 of epic #4): hears, while the person's connection is open, that the pending approvals of one of their
 * Rooms changed, so the list of Rooms reads its `pendingApprovals` again. Only the Room's id comes, never the request.
 */
export async function followAttention(
  deps: Pick<Deps, "redis">,
  auth: AuthContext,
  onAttention: (roomId: string) => void,
): Promise<() => Promise<void>> {
  return deps.redis.subscribe(personChannel(auth.userId), (message) => {
    const notice = parseAttentionNotice(message);
    if (notice) onAttention(notice.roomId);
  });
}
