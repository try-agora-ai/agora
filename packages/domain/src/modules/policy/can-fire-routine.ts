/**
 * #1370 (ADR-0165): whether the workspace spent so fast that its Routines pause: what it spent in the hour, at or past
 * `poolPercent` of the cycle's pool, in integers. Reaching the share exactly is reaching it. A workspace with no pool
 * has no share to reach.
 */
export function spendVelocityReached(facts: {
  spentMillicredits: number;
  poolMillicredits: number;
  poolPercent: number;
}): boolean {
  if (facts.poolMillicredits <= 0) return false;
  return facts.spentMillicredits * 100 >= facts.poolMillicredits * facts.poolPercent;
}

/**
 * #1370 (ADR-0165): whether a call's agents were forgotten in it: a call inside a Room (`livekit`) where no one was heard
 * for `idleMs` since `lastHeardAt` (the last minute spoken, or the agents' arrival). An external meeting has its own
 * exit, when only bots are left (ADR-0144).
 */
export function agentsAreIdleInCall(facts: {
  platform: string;
  lastHeardAt: Date;
  now: Date;
  idleMs: number;
}): boolean {
  if (facts.platform !== "livekit") return false;
  return facts.now.getTime() - facts.lastHeardAt.getTime() >= facts.idleMs;
}
