import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";

/**
 * #968: how many access requests a person sends in an hour, at most, for a Room's entry, for a member and an agent or
 * for themself: every ask counts, a resend or a refusal too, so a loop of clicks cannot flood the Owners.
 */
const PER_HOUR = 20;

export type AccessRequestLimited = { code: "rate_limited"; retryAfterSeconds: number };

/** Counts the ask; past the limit, `rate_limited` with the seconds until the hour of the first ask ends. */
export async function limitAccessRequests(
  deps: Pick<Deps, "redis">,
  auth: AuthContext,
): Promise<AccessRequestLimited | undefined> {
  const hits = await deps.redis.countInWindow(`access-request-limit:${auth.workspaceId}:${auth.userId}`, 3600);
  return hits.count > PER_HOUR ? { code: "rate_limited", retryAfterSeconds: hits.secondsLeft } : undefined;
}
