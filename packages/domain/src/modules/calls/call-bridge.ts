import { fromPublicId, toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import { nameBasedUuid } from "../../platform/ids.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { findAgentSummaries } from "../agents/index.ts";
import { findPeopleNames } from "../identity/index.ts";
import { canBeHeardInCall } from "../policy/index.ts";
import { appendEvent, findEventBySeq, findMembership } from "../rooms/index.ts";
import { readRunReplyText } from "../runs/index.ts";
import { callRoomName } from "./call-room.ts";
import { starterOf } from "./call-view.ts";
import { dangerouslyFindCallById, dangerouslyListActiveInternalCalls, listCallAgents } from "./calls.repo.ts";
import {
  type HandedSpeech,
  handedRunsKey,
  handedSpeechChannel,
  handedSpeechKey,
  readHandedSpeech,
  waitAtMost,
} from "./speak-call-reply.ts";
import { toSpokenText } from "./spoken-text.ts";

// #1216 (ADR-0140): the API's side of the call's voice bridge, the service that brings the agents of a call inside a
// Room into its room of the media server and hears each person there on their own track. The bridge has no session
// and no database: its token (checked by the route) lets it see every call inside a Room, by id, and nothing else.

/** How long an agent's join token admits: only to connect; an agent in keeps its place after it expires. */
const AGENT_TOKEN_TTL_SECONDS = 300;

type BridgeDeps = Pick<Deps, "db" | "logger" | "callMedia">;
type CallNotFound = { code: "call_not_found" };

/** The calls the bridge should be in now: every call inside a Room that is going on. Empty with the calls off. */
export async function listBridgeCalls(deps: BridgeDeps): Promise<string[]> {
  if (deps.callMedia === undefined) return [];
  return dangerouslyListActiveInternalCalls(deps.db);
}

/** An active call inside a Room by its id, with who started it (whose access reads the Room); else null. */
async function activeInternalCall(deps: Pick<Deps, "db">, callId: string) {
  const found = await dangerouslyFindCallById(deps.db, callId);
  if (found?.platform !== "livekit" || found.state !== "active") return null;
  const auth = await starterOf(deps.db, { workspaceId: found.workspaceId }, found);
  return auth === null ? null : { call: found, auth };
}

/**
 * The bridge joins a call: where the media server is, and a join token for each agent of the call, as its own
 * `agent_…` with its name (`kind = agent`). Not found for a call that ended, a Meet call, or no call.
 */
export async function joinCallAsBridge(
  deps: BridgeDeps,
  callId: string,
): Promise<
  Result<{ url: string; room: string; agents: Array<{ agentId: string; name: string; token: string }> }, CallNotFound>
> {
  const media = deps.callMedia;
  if (media === undefined) return err({ code: "call_not_found" });
  const found = await activeInternalCall(deps, callId);
  if (found === null) return err({ code: "call_not_found" });
  const callAgents = await listCallAgents(deps.db, found.auth, callId);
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
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger" | "callMedia" | "calls">,
  input: { callId: string; speaker: string; key: string; text: string; durationMs: number },
): Promise<Result<{ seq: number } | null, CallNotFound>> {
  if (deps.callMedia === undefined) return err({ code: "call_not_found" });
  const found = await activeInternalCall(deps, input.callId);
  if (found === null) return err({ code: "call_not_found" });
  const ids = { callId: toPublicId("call", input.callId) };
  const userId = fromPublicId("user", input.speaker);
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
  await deps.calls?.sessions?.tellLine({ callId: input.callId, workspaceId: found.call.workspaceId, seq });
  return ok({ seq });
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
  const found = await activeInternalCall(deps, callId);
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
  found: NonNullable<Awaited<ReturnType<typeof activeInternalCall>>>,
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
  found: NonNullable<Awaited<ReturnType<typeof activeInternalCall>>>,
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
  const found = await activeInternalCall(deps, input.callId);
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
