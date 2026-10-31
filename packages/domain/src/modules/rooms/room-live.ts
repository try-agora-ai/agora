import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { errorFields } from "../../platform/logger.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { canAppearInRoom } from "../policy/index.ts";
import { type RoomNotFound, requireRoomAccess } from "./require-room-access.ts";

// #15: presence and "typing" are ephemeral. They live only in Redis, with an expiry, and travel on the realtime
// channel; never in the Room's log nor in Postgres. If Redis restarts, the next heartbeat and typing signal rebuild
// them. Starting values, to be calibrated: the client beats every 20 s.
const PRESENCE_TTL_MS = 45_000;
const TYPING_TTL_MS = 5_000;
/** At most one accepted typing signal per person and Room in this window. */
const TYPING_WINDOW_SECONDS = 2;
/**
 * #19: an agent writing lasts this long without being renewed. The run worker renews it with each heartbeat of the
 * model's turn (every 2 s by default), so a worker that dies takes the line off the Room within this time.
 */
const AGENT_WRITING_TTL_MS = 10_000;

/**
 * Who is typing: a person, or an agent whose run is working (#19), with the step one of its runs is in, if any (#320).
 */
type TypingAuthor = { type: "user"; id: string } | { type: "agent"; id: string; step?: ShownStep };

/**
 * #522: the steps of the model and of the gate, as their kind alone says them: waiting for the model's first token,
 * writing, having the reply checked, writing it again after the gate refused it.
 */
const MODEL_STEPS = ["waiting_for_model", "writing", "checking_reply", "writing_again"] as const;
export type ModelStep = (typeof MODEL_STEPS)[number];
const isModelStep = (kind: string): kind is ModelStep => MODEL_STEPS.some((each) => each === kind);

/** A step as the Room's readers see it: its kind, since when, and, #385, the agent a waiting run waits for. */
type ShownStep =
  | { kind: "searching_library" | ModelStep; startedAtMs: number }
  | { kind: "waiting_for_run"; agentId: string; startedAtMs: number };

/** What a follower of the Room sees live, besides the log. */
export type RoomLiveState = { present: string[]; typing: TypingAuthor[] };

/** The channel that tells every instance that the live state of a Room changed. Nothing else travels on it. */
export const roomLiveChannel = (roomId: string): string => `room-live:${roomId}`;

// One entry per (Room, person, stream): a person is present while one of their streams is alive.
const presenceKey = (roomId: string) => `presence:${roomId}`;
const typingKey = (roomId: string) => `typing:${roomId}`;
const presenceMember = (userId: string, streamId: string) => `${userId}:${streamId}`;
// One entry per (Room, run): two runs of the same agent at once each keep it writing until the last one ends.
const agentWritingKey = (roomId: string) => `agent-writing:${roomId}`;
const agentWritingMember = (agentId: string, runId: string) => `${agentId}:${runId}`;
// One entry per step of a run (#320), `<agent>:<run>:<step>:<started at>`: the start travels in the entry, so the end
// removes exactly it, and two steps of one run at once each keep theirs. #385: a wait adds `:<agent waited for>`.
const agentStepKey = (roomId: string) => `agent-step:${roomId}`;
const agentStepMember = (step: StepOfRun) => {
  const entry = `${agentWritingMember(step.agentId, step.runId)}:${step.step}:${step.startedAtMs}`;
  return step.step === "waiting_for_run" ? `${entry}:${step.agentWaitedFor}` : entry;
};

type LiveDeps = Pick<Deps, "redis" | "clock" | "logger">;

async function announceLiveChange(deps: LiveDeps, roomId: string): Promise<void> {
  await deps.redis.publish(roomLiveChannel(roomId), "changed");
}

/**
 * Marks a stream of the person as alive in the Room until the presence expires. Called only when the stream opens:
 * the heartbeat renews this entry and never creates it (ADR-0025). The caller has already checked that the person is
 * an active member.
 */
export async function enterPresence(
  deps: LiveDeps,
  auth: AuthContext,
  input: { roomId: string; streamId: string },
): Promise<void> {
  const now = deps.clock.now().getTime();
  const added = await deps.redis.addToExpiringSet(
    presenceKey(input.roomId),
    presenceMember(auth.userId, input.streamId),
    now + PRESENCE_TTL_MS,
    PRESENCE_TTL_MS,
  );
  if (added) await announceLiveChange(deps, input.roomId);
}

/**
 * The stream closed cleanly: its entry goes at once. A failure is logged, not raised: the entry expires by itself.
 * A heartbeat of this stream still on its way finds no entry and renews nothing (ADR-0025).
 */
export async function leavePresence(
  deps: LiveDeps,
  auth: AuthContext,
  input: { roomId: string; streamId: string },
): Promise<void> {
  try {
    await deps.redis.removeFromExpiringSet(presenceKey(input.roomId), presenceMember(auth.userId, input.streamId));
    await announceLiveChange(deps, input.roomId);
  } catch (error) {
    deps.logger.warn("room presence leave failed", {
      roomId: toPublicId("room", input.roomId),
      ...errorFields(error),
    });
  }
}

/**
 * Who is present and who is typing in the Room now, by `deps.clock`. People only, each once however many streams
 * they have, in a stable order.
 */
export async function readRoomLiveState(deps: LiveDeps, roomId: string): Promise<RoomLiveState> {
  const now = deps.clock.now().getTime();
  const [entries = [], typing = [], writing = [], steps = []] = await deps.redis.readExpiringSets(
    [presenceKey(roomId), typingKey(roomId), agentWritingKey(roomId), agentStepKey(roomId)],
    now,
  );
  const before = (entry: string) => entry.slice(0, entry.indexOf(":"));
  const present = [...new Set(entries.map(before))].sort();
  const agents = [...new Set(writing.map(before))].sort();
  return {
    present,
    typing: [
      ...typing.sort().map((id) => ({ type: "user" as const, id })),
      ...agents.map((id) => {
        const step = stepOfAgent(id, steps, new Set(writing));
        return step ? { type: "agent" as const, id, step } : { type: "agent" as const, id };
      }),
    ],
  };
}

/**
 * The step an agent shows: of the runs still writing, the one that started first, so the time on the line does not
 * jump back while another run of the agent starts a step.
 */
function stepOfAgent(agentId: string, steps: string[], writing: Set<string>): ShownStep | undefined {
  let shown: ShownStep | undefined;
  for (const entry of steps) {
    const [agent = "", run = "", kind = "", startedAt = "", waitedFor = ""] = entry.split(":");
    if (agent !== agentId || !writing.has(agentWritingMember(agent, run))) continue;
    const startedAtMs = Number(startedAt);
    if (shown && startedAtMs >= shown.startedAtMs) continue;
    if (kind === "searching_library" || isModelStep(kind)) shown = { kind, startedAtMs };
    else if (kind === "waiting_for_run" && waitedFor !== "") shown = { kind, agentId: waitedFor, startedAtMs };
  }
  return shown;
}

/** The run of an agent in a Room: what its writing signal is about. */
type WritingRun = { roomId: string; agentId: string; runId: string };

/**
 * The live state is a nicety (#15): Redis being down never fails the run, which still posts its reply. A failure is
 * logged, and the signal expires by itself.
 */
async function quietly(deps: LiveDeps, run: WritingRun, change: () => Promise<void>): Promise<void> {
  try {
    await change();
  } catch (error) {
    deps.logger.warn("agent writing signal failed", {
      roomId: toPublicId("room", run.roomId),
      runId: toPublicId("run", run.runId),
      ...errorFields(error),
    });
  }
}

/**
 * #19, item 2: the agent's run is working, and every reader of the Room sees that it writes, for
 * `AGENT_WRITING_TTL_MS` unless renewed. Ephemeral: nothing enters the Room's log nor Postgres. Only ids travel.
 */
export async function startAgentWriting(deps: LiveDeps, run: WritingRun): Promise<void> {
  await quietly(deps, run, async () => {
    const now = deps.clock.now().getTime();
    const member = agentWritingMember(run.agentId, run.runId);
    await deps.redis.addToExpiringSet(
      agentWritingKey(run.roomId),
      member,
      now + AGENT_WRITING_TTL_MS,
      AGENT_WRITING_TTL_MS,
    );
    await announceLiveChange(deps, run.roomId);
  });
}

/**
 * The run is still working: its signal lasts another `AGENT_WRITING_TTL_MS`. A signal found expired (a worker that
 * died, a late renewal, Redis restarted) is logged and written again, so the line comes back with the run.
 */
export async function renewAgentWriting(deps: LiveDeps, run: WritingRun): Promise<void> {
  await quietly(deps, run, async () => {
    const nowMs = deps.clock.now().getTime();
    const key = agentWritingKey(run.roomId);
    const member = agentWritingMember(run.agentId, run.runId);
    const times = { nowMs, expiresAtMs: nowMs + AGENT_WRITING_TTL_MS, keyTtlMs: AGENT_WRITING_TTL_MS };
    if (await deps.redis.renewInExpiringSet(key, member, times)) return;
    // The source of the log of a writing signal that expired before its run ended (#19, observability).
    deps.logger.warn("agent writing signal expired before the run ended", {
      roomId: toPublicId("room", run.roomId),
      agentId: toPublicId("agent", run.agentId),
      runId: toPublicId("run", run.runId),
    });
    await deps.redis.addToExpiringSet(key, member, times.expiresAtMs, times.keyTtlMs);
    await announceLiveChange(deps, run.roomId);
  });
}

/** The run ended, whichever way: the agent stops writing at once instead of after the expiry. */
export async function stopAgentWriting(deps: LiveDeps, run: WritingRun): Promise<void> {
  await quietly(deps, run, async () => {
    await deps.redis.removeFromExpiringSet(agentWritingKey(run.roomId), agentWritingMember(run.agentId, run.runId));
    await announceLiveChange(deps, run.roomId);
  });
}

/**
 * #320: what a run is doing while it writes, shown on its agent's line with the time since it started. Only the kind
 * of step travels, never what the tool was asked (ADR-0014).
 */
/** #385: a run waiting for another names the agent of the run it waits for (`agentWaitedFor`). */
type StepOfRun = WritingRun & { startedAtMs: number } & (
    | { step: "searching_library" | ModelStep }
    | { step: "waiting_for_run"; agentWaitedFor: string }
  );

/**
 * The step entry is shown only while its run writes, so it needs no renewal: a worker that dies takes it off with the
 * writing signal. Its own expiry only bounds a step whose end was lost (Redis down at that moment); a step longer
 * than this shows the run writing again, unless it renews its entry (`renewAgentStep`, #385). A starting value.
 */
const AGENT_STEP_TTL_MS = 60_000;

/** The run's step starts: its agent's line says so until `endAgentStep`. Redis being down never fails the step. */
export async function startAgentStep(deps: LiveDeps, step: StepOfRun): Promise<void> {
  await quietly(deps, step, async () => {
    const now = deps.clock.now().getTime();
    await deps.redis.addToExpiringSet(
      agentStepKey(step.roomId),
      agentStepMember(step),
      now + AGENT_STEP_TTL_MS,
      AGENT_STEP_TTL_MS,
    );
    await announceLiveChange(deps, step.roomId);
  });
}

/** The run's step ended: its agent's line goes back to writing. */
export async function endAgentStep(deps: LiveDeps, step: StepOfRun): Promise<void> {
  await quietly(deps, step, async () => {
    await deps.redis.removeFromExpiringSet(agentStepKey(step.roomId), agentStepMember(step));
    await announceLiveChange(deps, step.roomId);
  });
}

/**
 * #385: the run's step goes on: its entry lasts another `AGENT_STEP_TTL_MS`, for a step that may outlast it, as a wait
 * for another run of up to 10 minutes. An entry found expired (Redis restarted, a renewal late) is logged and written
 * again (#522).
 */
export async function renewAgentStep(deps: LiveDeps, step: StepOfRun): Promise<void> {
  await quietly(deps, step, async () => {
    const nowMs = deps.clock.now().getTime();
    const key = agentStepKey(step.roomId);
    const member = agentStepMember(step);
    const times = { nowMs, expiresAtMs: nowMs + AGENT_STEP_TTL_MS, keyTtlMs: AGENT_STEP_TTL_MS };
    if (await deps.redis.renewInExpiringSet(key, member, times)) return;
    // #522: the source of the log of a step that expired before it ended, as of a writing signal; only ids and its kind.
    deps.logger.warn("agent step expired before it ended", {
      roomId: toPublicId("room", step.roomId),
      agentId: toPublicId("agent", step.agentId),
      runId: toPublicId("run", step.runId),
      step: step.step,
    });
    await deps.redis.addToExpiringSet(key, member, times.expiresAtMs, times.keyTtlMs);
    await announceLiveChange(deps, step.roomId);
  });
}

/** The heartbeat's stream has no valid entry in a Room: it closed, or its presence expired or was lost. */
type StreamNotFound = { code: "stream_not_found" };

/**
 * The heartbeat of a stream: keeps the person present in each of its Rooms for another `PRESENCE_TTL_MS`. The
 * person must read every Room, or nothing is renewed, as when the stream opened. A Room an Owner reads without being a
 * member has no presence to renew and is passed over (#21).
 * ADR-0025: it only renews entries still valid, never creates one. A Room where the stream has none (it closed, its
 * entry expired because heartbeats were late, or Redis lost it) answers `stream_not_found`, and the client opens a
 * new stream, whose opening makes the person present again.
 */
export async function renewPresence(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger">,
  auth: AuthContext,
  input: { streamId: string; roomIds: string[] },
): Promise<Result<void, RoomNotFound | StreamNotFound>> {
  const present: string[] = [];
  for (const roomId of input.roomIds) {
    const access = await requireRoomAccess(deps, auth, roomId);
    if (!access.ok) return err(access.error);
    if (canAppearInRoom(auth, access.value)) present.push(roomId);
  }
  const nowMs = deps.clock.now().getTime();
  const renewed = await Promise.all(
    present.map((roomId) =>
      deps.redis.renewInExpiringSet(presenceKey(roomId), presenceMember(auth.userId, input.streamId), {
        nowMs,
        expiresAtMs: nowMs + PRESENCE_TTL_MS,
        keyTtlMs: PRESENCE_TTL_MS,
      }),
    ),
  );
  if (renewed.includes(false)) return err({ code: "stream_not_found" });
  return ok(undefined);
}

/**
 * `typing(room_id)`: the person started or goes on writing (`typing: true`), or emptied the composer or sent the
 * message (`false`). What they write never leaves the browser; only that they are writing. An active member only: an
 * Owner who only reads the Room gets `room_not_found` (#21).
 * Starts are limited to one per person and Room in each window of `TYPING_WINDOW_SECONDS`, by `deps.clock`; one over
 * it is dropped (`accepted: false`), and the client's next signal renews the state anyway.
 */
export async function signalTyping(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger">,
  auth: AuthContext,
  input: { roomId: string; typing: boolean },
): Promise<Result<{ accepted: boolean }, RoomNotFound>> {
  const access = await requireRoomAccess(deps, auth, input.roomId, canAppearInRoom);
  if (!access.ok) return err(access.error);
  const ids = { roomId: toPublicId("room", input.roomId), userId: toPublicId("user", auth.userId) };
  if (!input.typing) {
    await deps.redis.removeFromExpiringSet(typingKey(input.roomId), auth.userId);
    await announceLiveChange(deps, input.roomId);
    return ok({ accepted: true });
  }
  const now = deps.clock.now().getTime();
  // The window is a bucket of the clock in the key, so a counter of Redis limits it without reading Redis's time.
  const window = Math.floor(now / (TYPING_WINDOW_SECONDS * 1_000));
  const hits = await deps.redis.countInWindow(
    `typing-rate:${input.roomId}:${auth.userId}:${window}`,
    TYPING_WINDOW_SECONDS * 2,
  );
  if (hits.count > 1) {
    // The source of the "signals dropped by the limit" metric.
    deps.logger.info("typing signal dropped", { ...ids, reason: "rate_limit" });
    return ok({ accepted: false });
  }
  // The source of the typing signal rate metric.
  deps.logger.info("typing signal accepted", ids);
  await deps.redis.addToExpiringSet(typingKey(input.roomId), auth.userId, now + TYPING_TTL_MS, TYPING_TTL_MS);
  await announceLiveChange(deps, input.roomId);
  return ok({ accepted: true });
}
