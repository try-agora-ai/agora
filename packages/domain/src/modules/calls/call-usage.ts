import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { WorkspaceScope } from "../../platform/auth-context.ts";
import { nameBasedUuid } from "../../platform/ids.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import {
  billingEnforcedOn,
  type CallParticipant,
  type CallUsageSource,
  callHasUsage,
  hasCreditsForCall,
  lastHeardInCall,
  recordCallWindowUsage,
} from "../billing/index.ts";
import { agentsAreIdleInCall } from "../policy/index.ts";
import { appendEvent, findEventByEventId } from "../rooms/index.ts";
import {
  type CallRecord,
  clearCallCreditsOut,
  dangerouslyFindCallById,
  findCall,
  findCallCreditsOutAt,
  listCallAgents,
  markCallCreditsOut,
} from "./calls.repo.ts";

// #1339 (ADR-0155): the minutes a call uses, as its voice bridge and its meeting gateway measure them, and what running
// out of credits does to it. With billing enforced and no credits, the Room is told once, and 5 minutes later the
// agents leave and the transcription stops; the people's call goes on. A new call gets no agents.

/** How long a call keeps its agents after its workspace ran out of credits. */
const CALL_CREDITS_GRACE_MS = 5 * 60_000;

/** #1370 (ADR-0165): how long a call inside a Room keeps its agents with no one heard, unless configured. */
const CALL_IDLE_MS = 10 * 60_000;

/** #1370: the one `call.agents_idle` of a call, by its id: found again by every later report and join. */
const agentsIdleEventId = (callId: string) => nameBasedUuid(`call.agents_idle:${callId}`);

/** Who reports: the bridge measures the people's and the agents' audio, the gateway its time in the meeting. */
type Reporter = "bridge" | "gateway";
const REPORTED_BY: Record<CallUsageSource, Reporter> = {
  call_transcription: "bridge",
  call_voice: "bridge",
  call_session: "bridge",
  meeting: "gateway",
};

export type CallUsageWindow = {
  source: CallUsageSource;
  participant: CallParticipant;
  windowStart: Date;
  ms: number;
};

type CallUsageDeps = Pick<Deps, "db" | "redis" | "clock" | "logger" | "billing">;
type CallNotFound = { code: "call_not_found" };

/**
 * ADR-0155: records each minute a service reports for a call, once by its key, in any order, and answers whether the
 * agents must leave the call now. A call that ended still takes its last minutes. Not found for no call, a minute of a
 * source the reporter does not measure, or an agent that is not of the call.
 */
export async function receiveCallUsage(
  deps: CallUsageDeps,
  input: { callId: string; reporter: Reporter; windows: CallUsageWindow[] },
): Promise<Result<{ leave: boolean }, CallNotFound>> {
  const found = await dangerouslyFindCallById(deps.db, input.callId);
  if (found === undefined) return err({ code: "call_not_found" });
  const scope = { workspaceId: found.workspaceId };
  if (input.windows.some((window) => REPORTED_BY[window.source] !== input.reporter)) {
    return err({ code: "call_not_found" });
  }
  const agents = new Set((await listCallAgents(deps.db, scope, found.id)).map((one) => one.agentId));
  if (input.windows.some((window) => window.participant.kind === "agent" && !agents.has(window.participant.id))) {
    return err({ code: "call_not_found" });
  }
  for (const window of input.windows) {
    await recordCallWindowUsage(deps, scope, {
      ...window,
      callId: found.id,
      roomId: found.roomId,
      startedBy: found.startedBy,
    });
  }
  // ADR-0014: counts by source only.
  deps.logger.info("call usage reported", {
    callId: toPublicId("call", found.id),
    reporter: input.reporter,
    windows: input.windows.length,
    ms: input.windows.reduce((sum, window) => sum + window.ms, 0),
  });
  return ok({ leave: await agentsMustLeave(deps, scope, found) });
}

/**
 * ADR-0155: whether the call's agents must be out now. With credits (or in shadow) never, and a mark left by an earlier
 * shortage is cleared. Without: the first time, the call is marked and the Room told; the agents leave 5 minutes after
 * the mark. A call that never used a minute is new, and gets no agents at all.
 */
export async function agentsMustLeave(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger" | "billing">,
  scope: WorkspaceScope,
  found: CallRecord,
): Promise<boolean> {
  if (found.state !== "active") return true;
  if (await agentsForgotten(deps, scope, found)) return true;
  const outAt = await findCallCreditsOutAt(deps.db, scope, found.id);
  if (await hasCreditsForCall(deps, scope)) {
    if (outAt !== null) {
      await clearCallCreditsOut(deps.db, scope, found.id);
      deps.logger.info("call credits back", { callId: toPublicId("call", found.id) });
    }
    return false;
  }
  if (outAt !== null) return deps.clock.now().getTime() - outAt.getTime() >= CALL_CREDITS_GRACE_MS;
  const now = deps.clock.now();
  // A new call starts with its grace already spent: it takes no agents in. New is no agent ever in it (the media
  // server's webhook) and no minute used: a call under way with nothing billed yet keeps its grace.
  const agentWasIn = (await listCallAgents(deps.db, scope, found.id)).some(
    (one) => one.state === "in_call" || one.state === "left",
  );
  const isNew = !agentWasIn && !(await callHasUsage(deps, scope, { callId: found.id }));
  const at = isNew ? new Date(now.getTime() - CALL_CREDITS_GRACE_MS) : now;
  const told = await appendEvent<{ code: "already_out" }>(
    deps,
    scope,
    {
      roomId: found.roomId,
      eventId: nameBasedUuid(`call.out_of_credits:${found.id}:${at.toISOString()}`),
      type: "call.out_of_credits",
      author: { type: "system" },
      payload: { callId: found.id },
    },
    {
      authorize: async () => ok(undefined),
      // Under the Room's lock: two reports at once mark the call, and tell the Room, once.
      change: async (tx) =>
        (await markCallCreditsOut(tx, scope, found.id, at)) ? ok(undefined) : err({ code: "already_out" as const }),
    },
  );
  if (!told.ok && told.error.code !== "already_out") {
    throw new Error(`A call out of credits was not told: ${told.error.code}`);
  }
  deps.logger.info("call out of credits", { callId: toPublicId("call", found.id), isNew });
  if (!told.ok) {
    const marked = await findCallCreditsOutAt(deps.db, scope, found.id);
    return marked !== null && now.getTime() - marked.getTime() >= CALL_CREDITS_GRACE_MS;
  }
  return isNew;
}

/**
 * #1370 (ADR-0165): whether the call's agents were forgotten in it, with billing enforced: once no one was heard in a
 * call inside the Room for 10 minutes (since the last minute spoken, or since the agents came in), the Room is told,
 * once, and the agents stay out of this call from then on. Its minutes stop with them: with no agent, the bridge
 * neither speaks nor listens.
 */
async function agentsForgotten(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger" | "billing">,
  scope: WorkspaceScope,
  found: CallRecord,
): Promise<boolean> {
  if (found.platform !== "livekit" || !(await billingEnforcedOn(deps, scope))) return false;
  if ((await findEventByEventId(deps.db, scope, found.roomId, agentsIdleEventId(found.id))) !== undefined) return true;
  // Only an agent that came in can be forgotten: one still joining (the bridge late to connect) has not heard anyone.
  const entries = (await listCallAgents(deps.db, scope, found.id)).flatMap((one) =>
    one.state === "in_call" && one.enteredAt !== null ? [one.enteredAt.getTime()] : [],
  );
  if (entries.length === 0) return false;
  const heard = await lastHeardInCall(deps, scope, { callId: found.id });
  const lastHeardAt = new Date(Math.max(...entries, heard?.getTime() ?? 0));
  const now = deps.clock.now();
  const idleMs = deps.billing?.callIdleMs ?? CALL_IDLE_MS;
  if (!agentsAreIdleInCall({ platform: found.platform, lastHeardAt, now, idleMs })) return false;
  const told = await appendEvent<{ code: "call_ended" }>(
    deps,
    scope,
    {
      roomId: found.roomId,
      eventId: agentsIdleEventId(found.id),
      type: "call.agents_idle",
      author: { type: "system" },
      payload: { callId: found.id, idleMinutes: Math.round(idleMs / 60_000) },
    },
    // Under the Room's lock: a call that ended meanwhile is told nothing after its `call.ended`.
    {
      authorize: async (tx) =>
        (await findCall(tx, scope, found.id))?.state === "active"
          ? ok(undefined)
          : err({ code: "call_ended" as const }),
    },
  );
  if (!told.ok && told.error.code === "call_ended") return true;
  if (!told.ok) throw new Error(`A forgotten call was not told: ${told.error.code}`);
  // ADR-0014: ids and the reason only. The source of the count of the agents' exits by reason: once per call, so a
  // join and a report that both found the call idle count it once.
  if (!told.value.resent)
    deps.logger.info("call agents left", { callId: toPublicId("call", found.id), reason: "idle" });
  return true;
}
