import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { WorkspaceScope } from "../../platform/auth-context.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { debitUsage, hasModelCredits } from "./usage-debits.ts";
import {
  insertUsageEvent,
  selectCallHasUsage,
  selectCallUsageEvents,
  selectLastSpokenCallMinute,
  selectLatestCallWindowBefore,
} from "./usage-event.repo.ts";

// #1339 (ADR-0155): the minutes a call uses. The call's voice bridge and the meeting gateway measure each use by the
// minute and report it; each minute of each participant is one usage event, keyed so a minute sent again is one row,
// and one debit by the same rule as a Run's call (ADR-0151), at the voice or the meeting multiplier.

/** What a call uses, by the minute. */
const CALL_USAGE_SOURCES = ["call_transcription", "call_voice", "call_session", "meeting"] as const;
export type CallUsageSource = (typeof CALL_USAGE_SOURCES)[number];

/**
 * ADR-0155 (amending ADR-0145): the price of a minute of each use, in millionths of a dollar, with the model it is the
 * price of and where it was read. Changing a price changes the version.
 */
const AUDIO_PRICES_VERSION = "2026-11-24";
const AUDIO_PRICES: Record<CallUsageSource, { model: string; microUsdPerMinute: number }> = {
  // https://developers.openai.com/api/docs/models/gpt-live-transcribe, read 2026-11-24: US$ 0.017 a minute of audio.
  call_transcription: { model: "gpt-live-transcribe", microUsdPerMinute: 17_000 },
  // ASSUMPTION (no public price confirmed on 2026-11-24): the top of the discovery's US$ 0.02–0.05 a minute said, so
  // the cost is never below the real one.
  call_voice: { model: "gpt-realtime-2.1-mini", microUsdPerMinute: 50_000 },
  // ADR-0139 and https://developers.openai.com/api/docs/models/gpt-live-1, read 2026-11-24: US$ 0.05 a session minute.
  call_session: { model: "gpt-live-1", microUsdPerMinute: 50_000 },
  // ASSUMPTION (our own compute, no vendor price): one browser for a meeting, ~US$ 0.10 an hour of 1–2 vCPU and 2 GB,
  // read from the discovery of 2026-11-23; the meeting's transcription is metered as `call_transcription`.
  meeting: { model: "meeting-gateway", microUsdPerMinute: 2_000 },
};

/** The cost of `ms` of a use, in whole millionths of a dollar, rounded up once. */
function audioCostMicroUsd(source: CallUsageSource, ms: number): number {
  return Math.ceil((ms * AUDIO_PRICES[source].microUsdPerMinute) / 60_000);
}

/**
 * Who used the minute: a person transcribed (`user_…`), an agent (`agent_…`), or the call itself: the meeting's
 * browser, or the external meeting's one track, everyone there at once (`call`).
 */
export type CallParticipant = { kind: "user"; id: string } | { kind: "agent"; id: string } | { kind: "call" };

export type CallWindowUsage = {
  source: CallUsageSource;
  callId: string;
  roomId: string;
  /** Who started the call: the requester of every use of it. */
  startedBy: string;
  participant: CallParticipant;
  /** The start of the minute, UTC. */
  windowStart: Date;
  ms: number;
};

/** ADR-0155: the uses measured as one stretch of time, whose missing minute is a minute lost, not a silence. */
const CONTINUOUS: ReadonlySet<CallUsageSource> = new Set(["call_session", "meeting"]);
/** The most minutes of a gap written as unknown at once: a meeting is attended for 180 minutes at most. */
const MAX_GAP_MINUTES = 180;
const MINUTE_MS = 60_000;

const participantKey = (participant: CallParticipant, callId: string): string =>
  participant.kind === "call" ? toPublicId("call", callId) : toPublicId(participant.kind, participant.id);

/**
 * ADR-0155: `call_<id>:<source>:<participant>:<minute>`. A minute written as unknown has a key of its own, so the real
 * report that comes late is still written, and the unknown one is never billed.
 */
const callWindowKey = (input: CallWindowUsage, known: boolean): string =>
  `${toPublicId("call", input.callId)}:${input.source}:${participantKey(input.participant, input.callId)}:${input.windowStart.toISOString()}${known ? "" : ":unknown"}`;

type CallUsageDeps = Pick<Deps, "db" | "clock" | "logger" | "billing">;

/**
 * ADR-0155: records a minute of a call's use, once, and debits it. For a use measured as one stretch, the minutes
 * missing between the last one recorded and this one are recorded as unknown usage first: they were used, and their
 * report was lost. True when this write recorded the minute.
 */
export async function recordCallWindowUsage(
  deps: CallUsageDeps,
  scope: WorkspaceScope,
  input: CallWindowUsage,
): Promise<boolean> {
  if (CONTINUOUS.has(input.source)) {
    const last = await selectLatestCallWindowBefore(deps.db, scope, {
      callId: input.callId,
      source: input.source,
      userId: input.participant.kind === "user" ? input.participant.id : null,
      agentId: input.participant.kind === "agent" ? input.participant.id : null,
      before: input.windowStart,
    });
    if (last !== null) {
      const missing = Math.round((input.windowStart.getTime() - last.getTime()) / MINUTE_MS) - 1;
      for (let gap = 1; gap <= Math.min(missing, MAX_GAP_MINUTES); gap += 1) {
        const windowStart = new Date(last.getTime() + gap * MINUTE_MS);
        await writeWindow(deps, scope, { ...input, windowStart, ms: 0 }, false);
      }
    }
  }
  return writeWindow(deps, scope, input, true);
}

async function writeWindow(
  deps: CallUsageDeps,
  scope: WorkspaceScope,
  input: CallWindowUsage,
  known: boolean,
): Promise<boolean> {
  const now = deps.clock.now();
  const multiplier = multiplierOf(deps, input.source);
  const cost = known ? audioCostMicroUsd(input.source, input.ms) : 0;
  const usageKey = callWindowKey(input, known);
  const recorded = await insertUsageEvent(deps.db, scope, {
    id: uuidv7(now),
    source: input.source,
    runId: null,
    agentId: input.participant.kind === "agent" ? input.participant.id : null,
    roomId: input.roomId,
    requestedBy: input.startedBy,
    model: AUDIO_PRICES[input.source].model,
    inputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
    costMicroUsd: cost,
    priceVersion: known ? AUDIO_PRICES_VERSION : null,
    multiplier,
    billingPath: null,
    usageKnown: known,
    idempotencyKey: usageKey,
    callIndex: null,
    callId: input.callId,
    userId: input.participant.kind === "user" ? input.participant.id : null,
    quantityMs: input.ms,
    windowStart: input.windowStart,
    occurredAt: now,
    createdAt: now,
  });
  const log = { source: input.source, callId: toPublicId("call", input.callId), ms: input.ms };
  // ADR-0014: ids, the closed values and the milliseconds only; never a name or a word of the call.
  if (recorded) {
    deps.logger.info("usage event recorded", { ...log, usageKnown: known });
    deps.billing?.onUsageEvent?.(input.source);
  }
  // Debited once by its key, whoever writes it: a minute sent again finds its debit, as a retried call of a Run does.
  await debitUsage(deps, scope, {
    usageKey,
    runId: null,
    multiplier,
    usage: known ? { known: true, costMicroUsd: cost, billingPath: undefined } : { known: false },
    log,
  });
  return recorded;
}

/** ADR-0145: the multiplier of a call's minute, voice or meeting; 3 when the service gave none. */
function multiplierOf(deps: Pick<Deps, "billing">, source: CallUsageSource): number {
  const multipliers = deps.billing?.multipliers;
  if (multipliers === undefined) return 3;
  return source === "meeting" ? multipliers.meeting : multipliers.voice;
}

/**
 * ADR-0155: whether the workspace's calls may keep their agents: always in shadow (the switch off, the `internal`
 * plan), else only with credits left to spend and, #1349 (ADR-0152), not on a held plan: the rule of the calls to the
 * model outside a Run.
 */
export async function hasCreditsForCall(deps: Pick<Deps, "db" | "billing">, scope: WorkspaceScope): Promise<boolean> {
  return hasModelCredits(deps, scope);
}

/** ADR-0155: whether any minute of the call was recorded: a call with none has not begun to use. */
export async function callHasUsage(
  deps: Pick<Deps, "db">,
  scope: WorkspaceScope,
  input: { callId: string },
): Promise<boolean> {
  return selectCallHasUsage(deps.db, scope, input.callId);
}

/**
 * #1370 (ADR-0165): when anyone was last heard in the call: the end of the last minute a person was transcribed or an
 * agent spoke in, or null when no one spoke yet.
 */
export async function lastHeardInCall(
  deps: Pick<Deps, "db">,
  scope: WorkspaceScope,
  input: { callId: string },
): Promise<Date | null> {
  const minute = await selectLastSpokenCallMinute(deps.db, scope, input.callId);
  return minute === null ? null : new Date(minute.getTime() + MINUTE_MS);
}

/** #1339: the minutes of a call of the workspace as the domain reads them; none for a call of another. */
export async function listCallUsageEvents(deps: Pick<Deps, "db">, scope: WorkspaceScope, input: { callId: string }) {
  const rows = await selectCallUsageEvents(deps.db, scope, input.callId);
  return rows.map((row) => ({
    source: row.source,
    agentId: row.agentId,
    userId: row.userId,
    windowStart: row.windowStart,
    quantityMs: row.quantityMs,
    costMicroUsd: row.costMicroUsd,
    usageKnown: row.usageKnown,
    multiplier: row.multiplier,
    idempotencyKey: row.idempotencyKey,
  }));
}
