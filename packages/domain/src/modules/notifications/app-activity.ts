import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { errorFields } from "../../platform/logger.ts";

/**
 * ADR-0117: a person with the app open is told in it (the "@" and the marks of the list, the inbox's count), so no
 * browser notification goes to them. The mark lives only in Valkey, renewed while a realtime stream of theirs is
 * open, and expires by itself a little after the last one closes.
 */
const ACTIVE_TTL_SECONDS = 40;

const activeKey = (userId: string) => `app-active:${userId}`;

/** Called when the stream opens and at each of its heartbeats (every 15 s). Valkey down only loses the mark. */
export async function markActiveInApp(deps: Pick<Deps, "redis" | "logger">, auth: AuthContext): Promise<void> {
  try {
    await deps.redis.putExpiring(activeKey(auth.userId), "1", ACTIVE_TTL_SECONDS);
  } catch (error) {
    deps.logger.warn("app activity mark failed", errorFields(error));
  }
}

/** Whether the person has the app open now. Valkey down reads as not active: a notification too many, never none. */
export async function isActiveInApp(deps: Pick<Deps, "redis" | "logger">, userId: string): Promise<boolean> {
  try {
    return (await deps.redis.get(activeKey(userId))) !== null;
  } catch (error) {
    deps.logger.warn("app activity read failed", errorFields(error));
    return false;
  }
}
