import { fromPublicId, toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { Db } from "../../platform/db/create-db.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { nameBasedUuid } from "../../platform/ids.ts";
import { errorFields } from "../../platform/logger.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { findAgentSummaries } from "../agents/index.ts";
import { findPeopleNames } from "../identity/index.ts";
import { canBeHeardInCall, canBeHeardInExternalCall } from "../policy/index.ts";
import { appendEvent, findEventByEventId, findEventBySeq, findMembership } from "../rooms/index.ts";
import { readRunReplyText } from "../runs/index.ts";
import { callRoomName } from "./call-room.ts";
import { agentsMustLeave } from "./call-usage.ts";
import { starterOf } from "./call-view.ts";
import {
  type CallRecord,
  dangerouslyFindCallById,
  dangerouslyListActiveBridgedCalls,
  findCall,
  listCallAgents,
} from "./calls.repo.ts";
import { endCallBySystem } from "./end-call.ts";
import {
  type HandedSpeech,
  handedRunsKey,
  handedSpeechChannel,
  handedSpeechKey,
  readHandedSpeech,
  waitAtMost,
} from "./speak-call-reply.ts";
import { spokenCommandOf } from "./spoken-command.ts";
import { toSpokenText } from "./spoken-text.ts";

// #1216 (ADR-0140): the API's side of the call's voice bridge, the service that brings the agents of a call inside a
// Room into its room of the media server and hears each person there on their own track. The bridge has no session
// and no database: its token (checked by the route) lets it see every call inside a Room, by id, and nothing else.

/** How long an agent's join token admits: only to connect; an agent in keeps its place after it expires. */
const AGENT_TOKEN_TTL_SECONDS = 300;

type BridgeDeps = Pick<Deps, "db" | "logger" | "callMedia">;
type JoinDeps = BridgeDeps & Pick<Deps, "redis" | "clock" | "billing">;
type UtteranceDeps = Pick<
  Deps,
  "db" | "redis" | "clock" | "logger" | "callMedia" | "calls" | "meetingGateway" | "runLauncher"
>;
type CallNotFound = { code: "call_not_found" };

/**
 * The calls the bridge should be in now: every call going on, inside a Room or (#1255) in an external meeting, whose
 * audio the meeting gateway carries into the call's room. Empty with the calls off.
 */
export async function listBridgeCalls(deps: BridgeDeps): Promise<string[]> {
  if (deps.callMedia === undefined) return [];
  return dangerouslyListActiveBridgedCalls(deps.db);
}

/** An active call by its id, inside a Room or in an external meeting, with who started it; else null. */
async function activeBridgedCall(deps: Pick<Deps, "db">, callId: string) {
  const found = await dangerouslyFindCallById(deps.db, callId);
  if (found?.state !== "active") return null;
  const auth = await starterOf(deps.db, { workspaceId: found.workspaceId }, found);
  return auth === null ? null : { call: found, auth };
}

/**
 * The bridge joins a call: where the media server is, and a join token for each agent of the call, as its own
 * `agent_…` with its name (`kind = agent`). Not found for a call that ended, or no call.
 */
export async function joinCallAsBridge(
  deps: JoinDeps,
  callId: string,
): Promise<
  Result<{ url: string; room: string; agents: Array<{ agentId: string; name: string; token: string }> }, CallNotFound>
> {
  const media = deps.callMedia;
  if (media === undefined) return err({ code: "call_not_found" });
  const found = await activeBridgedCall(deps, callId);
  if (found === null) return err({ code: "call_not_found" });
  // #1339 (ADR-0155): out of credits with billing enforced, past the grace (or a new call), no agent goes in, and with
  // none the bridge hears no one: the transcription stops too.
  const callAgents = (await agentsMustLeave(deps, found.auth, found.call))
    ? []
    : await listCallAgents(deps.db, found.auth, callId);
  const names = await findAgentSummaries(
    deps.db,
    found.auth,
    callAgents.map((one) => one.agentId),
  );
  const room = callRoomName(callId);
  const agents = await Promise.all(
    callAgents.map(async (one) => {
      const name = names.get(one.agentId)?.name ?? "Agent";
      const token = await media.joinToken({
        room,
        identity: toPublicId("agent", one.agentId),
        name,
        kind: "agent",
        ttlSeconds: AGENT_TOKEN_TTL_SECONDS,
      });
      return { agentId: one.agentId, name, token };
    }),
  );
  deps.logger.info("call bridge joined", { callId: toPublicId("call", callId), agents: agents.length });
  return ok({ url: media.url, room, agents });
}

/**
 * A turn a person spoke in the call, as the bridge heard it on their own track: a `call.utterance` of the Room,
 * written by the system with the speaker's `user_…` and name. Who spoke comes from the track's identity, which only
 * our join token gives, so it is not guessed from a name. Someone who is no longer an active member of the Room is
 * not written (null), decided under the Room's lock. The same turn sent again finds the line it already wrote.
 */
export async function receiveBridgeUtterance(
  deps: UtteranceDeps,
  input: { callId: string; speaker: string | { name: string | null }; key: string; text: string; durationMs: number },
): Promise<Result<{ seq: number } | null, CallNotFound>> {
  if (deps.callMedia === undefined) return err({ code: "call_not_found" });
  const found = await activeBridgedCall(deps, input.callId);
  if (found === null) return err({ code: "call_not_found" });
  const ids = { callId: toPublicId("call", input.callId) };
  const speaker = input.speaker;
  if (typeof speaker !== "string") return receiveExternalUtterance(deps, found, { ...input, speaker });
  const userId = fromPublicId("user", speaker);
  const dropped = () => {
    deps.logger.info("call utterance dropped", { ...ids, reason: "not_a_member" });
    return ok(null);
  };
  if (userId === undefined) return dropped();
  const name = (await findPeopleNames(deps.db, found.auth, [userId])).get(userId) ?? "Member";
  const appended = await appendEvent<{ code: "not_a_member" }>(
    deps,
    found.auth,
    {
      roomId: found.call.roomId,
      eventId: nameBasedUuid(`call.utterance:${input.callId}:${input.key}`),
      type: "call.utterance",
      author: { type: "system" },
      payload: { callId: input.callId, speaker: { name, userId }, text: input.text, durationMs: input.durationMs },
    },
    {
      // Under the Room's lock: a member removed before it is not heard after their removal.
      authorize: async (tx) => {
        const membership = await findMembership(tx, found.auth, found.call.roomId, userId);
        return canBeHeardInCall({ membership }) ? ok(undefined) : err({ code: "not_a_member" as const });
      },
    },
  );
  if (!appended.ok && appended.error.code === "not_a_member") return dropped();
  if (!appended.ok) throw new Error(`A call utterance was not written (${appended.error.code})`);
  const seq = appended.value.event.seq;
  // #1217: the call's workflow hears the line (the participation gate, then the floor). Told again when the same turn
  // is sent again: a failure here fails the request, so the bridge's retry is what reaches the workflow; the workflow
  // takes each line once.
  const people = await peopleInCall(deps, input.callId);
  await deps.calls?.sessions?.tellLine({
    callId: input.callId,
    workspaceId: found.call.workspaceId,
    seq,
    ...(people !== undefined && people.length > 0 && { people }),
  });
  return ok({ seq });
}

/**
 * #1307: the userIds of the people the media server has in the call, which only the API reaches; undefined when it
 * fails to answer, and the turn then counts who spoke. Only ids reach the log.
 */
async function peopleInCall(deps: Pick<Deps, "callMedia" | "logger">, callId: string) {
  if (deps.callMedia === undefined) return undefined;
  try {
    const identities = await deps.callMedia.listParticipants(callRoomName(callId));
    return identities.flatMap((identity) => fromPublicId("user", identity) ?? []);
  } catch (error) {
    deps.logger.warn("call participants not read", { callId: toPublicId("call", callId), ...errorFields(error) });
    return undefined;
  }
}

/** #1255: shown for a turn of an external meeting whose speaker the bridge could not tell. */
const UNNAMED_SPEAKER = "Participant";

/** #1255: the one pause of a call's transcription, by its id: found under the Room's lock by every later line. */
const pausedEventId = (callId: string) => nameBasedUuid(`call.transcription_paused:${callId}`);

type Bridged = NonNullable<Awaited<ReturnType<typeof activeBridgedCall>>>;

/**
 * #1255: a turn of an external meeting, heard on the gateway's track and named by the bridge from who was speaking
 * there: a `call.utterance` of an external speaker, with the name the meeting showed and no `user_…`. Written only
 * while the policy hears external speakers (an external meeting, the gateway in it, the transcription not paused),
 * decided under the Room's lock. A spoken command is obeyed instead of written: "<agent>, leave" ends the call (the
 * gateway leaves the meeting), and "stop transcribing" pauses the transcription until the call ends.
 */
async function receiveExternalUtterance(
  deps: UtteranceDeps,
  found: Bridged,
  input: { callId: string; speaker: { name: string | null }; key: string; text: string; durationMs: number },
): Promise<Result<{ seq: number } | null, CallNotFound>> {
  const ids = { callId: toPublicId("call", input.callId) };
  const meetingState =
    found.call.platform === "livekit" ? null : ((await deps.meetingGateway?.state(input.callId)) ?? null);
  /**
   * Whether the external speaker is heard now: read under the Room's lock, the call still going on (an end that took
   * the lock first leaves nothing written after its `call.ended`) and the transcription not paused. `obeyPaused` for
   * "<agent>, leave", which is obeyed after a pause too: the meeting keeps the way to send the agents out.
   */
  const heard = async (tx: Db | Tx, obeyPaused = false) =>
    (await findCall(tx, found.auth, input.callId))?.state === "active" &&
    canBeHeardInExternalCall({
      platform: found.call.platform,
      meetingState,
      transcriptionPaused:
        !obeyPaused &&
        (await findEventByEventId(tx, found.auth, found.call.roomId, pausedEventId(input.callId))) !== undefined,
    });
  const dropped = (reason: "not_heard" | "command") => {
    deps.logger.info("call utterance dropped", { ...ids, reason });
    return ok(null);
  };
  const command = spokenCommandOf(input.text, await callAgentNames(deps, found.auth, found.call));
  if (command === "leave") {
    if (!(await heard(deps.db, true))) return dropped("not_heard");
    deps.logger.info("call command obeyed", { ...ids, command });
    await endCallBySystem(deps, found.auth, input.callId, "meeting_left");
    return dropped("command");
  }
  if (command === "stop_transcribing") {
    const paused = await appendEvent<{ code: "not_heard" }>(
      deps,
      found.auth,
      {
        roomId: found.call.roomId,
        eventId: pausedEventId(input.callId),
        type: "call.transcription_paused",
        author: { type: "system" },
        payload: { callId: input.callId },
      },
      // A pause already written is found as a resend: asked twice, it pauses once.
      { authorize: async (tx) => ((await heard(tx)) ? ok(undefined) : err({ code: "not_heard" as const })) },
    );
    if (!paused.ok && paused.error.code === "not_heard") return dropped("not_heard");
    if (!paused.ok) throw new Error(`A call's transcription was not paused (${paused.error.code})`);
    deps.logger.info("call command obeyed", { ...ids, command });
    return dropped("command");
  }
  const appended = await appendEvent<{ code: "not_heard" }>(
    deps,
    found.auth,
    {
      roomId: found.call.roomId,
      eventId: nameBasedUuid(`call.utterance:${input.callId}:${input.key}`),
      type: "call.utterance",
      author: { type: "system" },
      payload: {
        callId: input.callId,
        speaker: { name: input.speaker.name ?? UNNAMED_SPEAKER },
        text: input.text,
        durationMs: input.durationMs,
      },
    },
    // Under the Room's lock: a line after the pause is not written, however it raced with it.
    { authorize: async (tx) => ((await heard(tx)) ? ok(undefined) : err({ code: "not_heard" as const })) },
  );
  if (!appended.ok && appended.error.code === "not_heard") return dropped("not_heard");
  if (!appended.ok) throw new Error(`A call utterance was not written (${appended.error.code})`);
  const seq = appended.value.event.seq;
  await deps.calls?.sessions?.tellLine({ callId: input.callId, workspaceId: found.call.workspaceId, seq });
  return ok({ seq });
}

/** The names the call's agents are called by, for a spoken command. */
async function callAgentNames(deps: Pick<Deps, "db">, auth: Bridged["auth"], found: CallRecord) {
  const agents = await listCallAgents(deps.db, auth, found.id);
  const names = await findAgentSummaries(
    deps.db,
    auth,
    agents.map((one) => one.agentId),
  );
  return [...names.values()].map((one) => one.name);
}

type SpeechDeps = Pick<Deps, "db" | "redis" | "clock" | "logger" | "callMedia">;

/** #1217: a reply of the call to say, as the voice bridge takes it: who says it, the words, and the times before. */
export type BridgeSpeech = {
  runId: string;
  agentId: string;
  text: string;
  triggerSeq: number;
  times: { lineAt: Date | null; runQueuedAt: Date; runStartedAt: Date | null; replyPostedAt: Date; handedAt: Date };
};

/**
 * #1217 (ADR-0140): the voice bridge waits up to `waitMs` for the next reply of the call to say, and takes it: a reply
 * is taken once, whoever asks. Null when none came. The reply is read again from the Room's log, as the call's starter
 * reads it, so a run that ended without a reply in between is not said. Not found for a call that is not going on.
 */
export async function takeBridgeSpeech(
  deps: SpeechDeps,
  callId: string,
  options: { waitMs: number; signal?: AbortSignal },
): Promise<Result<BridgeSpeech | null, CallNotFound>> {
  if (deps.callMedia === undefined) return err({ code: "call_not_found" });
  const found = await activeBridgedCall(deps, callId);
  if (found === null) return err({ code: "call_not_found" });
  const until = deps.clock.now().getTime() + options.waitMs;
  let wake = Promise.withResolvers<void>();
  // Subscribed before the first take: a reply handed between the two still wakes the wait.
  const leave = await deps.redis.subscribe(handedSpeechChannel(callId), () => wake.resolve());
  try {
    for (;;) {
      wake = Promise.withResolvers<void>();
      const speech = await takeHanded(deps, found, callId);
      if (speech !== null) return ok(speech);
      const left = until - deps.clock.now().getTime();
      if (left <= 0 || options.signal?.aborted) return ok(null);
      await waitAtMost(wake.promise, left, options.signal);
    }
  } finally {
    await leave();
  }
}

/**
 * The oldest reply handed for the call that nobody took yet. Each run's key is taken atomically, so only one wait gets
 * a reply; one whose run ended without a reply is dropped, and the next is tried.
 */
async function takeHanded(
  deps: SpeechDeps,
  found: NonNullable<Awaited<ReturnType<typeof activeBridgedCall>>>,
  callId: string,
): Promise<BridgeSpeech | null> {
  const [runs = []] = await deps.redis.readExpiringSets([handedRunsKey(callId)], deps.clock.now().getTime());
  const waiting: HandedSpeech[] = [];
  for (const runId of runs) {
    const raw = await deps.redis.get(handedSpeechKey(runId));
    const one = raw === null ? undefined : readHandedSpeech(raw);
    if (one === undefined) await deps.redis.removeFromExpiringSet(handedRunsKey(callId), runId);
    else waiting.push(one);
  }
  // The workflow hands one reply at a time, so there is almost always one; a late retry's is older, and said first.
  for (const one of waiting.sort((a, b) => a.handedAt - b.handedAt)) {
    const raw = await deps.redis.take(handedSpeechKey(one.runId));
    await deps.redis.removeFromExpiringSet(handedRunsKey(callId), one.runId);
    if (raw === null) continue;
    const speech = await readHanded(deps, found, one);
    if (speech !== null) return speech;
  }
  return null;
}

async function readHanded(
  deps: SpeechDeps,
  found: NonNullable<Awaited<ReturnType<typeof activeBridgedCall>>>,
  handed: HandedSpeech,
): Promise<BridgeSpeech | null> {
  const reply = await readRunReplyText(deps, found.auth, handed.runId);
  if (reply.status !== "replied") return null;
  const text = toSpokenText(reply.text);
  if (text === "") return null;
  const line = await findEventBySeq(deps.db, found.auth, found.call.roomId, reply.triggerSeq);
  return {
    runId: handed.runId,
    agentId: handed.agentId,
    text,
    triggerSeq: reply.triggerSeq,
    times: {
      lineAt: line?.createdAt ?? null,
      runQueuedAt: reply.queuedAt,
      runStartedAt: reply.startedAt,
      replyPostedAt: reply.postedAt,
      handedAt: new Date(handed.handedAt),
    },
  };
}

/**
 * #1217: the voice bridge said a reply of the call to the end, was cut by a person, or could not say it: the call's
 * workflow, which waits for it, takes its next turn. Not found for a call that is not going on.
 */
export async function endBridgeSpeech(
  deps: Pick<Deps, "db" | "logger" | "callMedia" | "calls">,
  input: { callId: string; runId: string; outcome: "spoken" | "interrupted" | "failed" },
): Promise<Result<undefined, CallNotFound>> {
  if (deps.callMedia === undefined) return err({ code: "call_not_found" });
  const found = await activeBridgedCall(deps, input.callId);
  if (found === null) return err({ code: "call_not_found" });
  deps.logger.info("call reply ended", {
    callId: toPublicId("call", input.callId),
    runId: toPublicId("run", input.runId),
    outcome: input.outcome,
  });
  await deps.calls?.sessions?.tellSpeechEnded({
    callId: input.callId,
    workspaceId: found.call.workspaceId,
    runId: input.runId,
  });
  return ok(undefined);
}
