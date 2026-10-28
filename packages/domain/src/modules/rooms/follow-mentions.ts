import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { errorFields } from "../../platform/logger.ts";
import { canPostMessage } from "../policy/index.ts";
import { requireRoomAccess } from "./require-room-access.ts";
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
 * Hears, while the person's connection is open, that pending approvals (#388) or working runs (#417) changed in one
 * of their Rooms, so the list reads its current marks again. Only the Room's id comes, never the request.
 */
export async function followAttention(
  deps: Pick<Deps, "redis" | "db" | "logger">,
  auth: AuthContext,
  onAttention: (roomId: string, kind: "approvals" | "working") => void,
): Promise<() => Promise<void>> {
  let active = true;
  let pending = Promise.resolve();
  const unsubscribe = await deps.redis.subscribe(personChannel(auth.userId), (message) => {
    const notice = parseAttentionNotice(message);
    if (!notice) return;
    // ADR-0073: the person's channel is not a permission cache. Recheck the workspace and active membership at delivery.
    pending = pending
      .then(async () => {
        if (!active) return;
        const access = await requireRoomAccess(deps, auth, notice.roomId, canPostMessage);
        if (active && access.ok) onAttention(notice.roomId, notice.attention);
      })
      .catch((error: unknown) => {
        deps.logger.warn("room attention delivery failed", errorFields(error));
      });
  });
  return async () => {
    active = false;
    await unsubscribe();
    await pending;
  };
}
