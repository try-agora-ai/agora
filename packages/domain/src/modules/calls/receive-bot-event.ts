import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { WorkspaceScope } from "../../platform/auth-context.ts";
import { nameBasedUuid } from "../../platform/ids.ts";
import { errorFields } from "../../platform/logger.ts";
import type { MeetingBotEvent } from "../../ports/meeting-bot.ts";
import { findAgentSummaries } from "../agents/index.ts";
import { findPeopleNames } from "../identity/index.ts";
import { appendEvent, findRoomRoster, listActiveMemberIds } from "../rooms/index.ts";
import { isCallHeardFromAudio } from "./call-audio-socket.ts";
import { starterOf } from "./call-view.ts";
import {
  type CallAgentRecord,
  dangerouslyFindCallAgentByBotRef,
  findCall,
  listCallAgents,
  setCallAgentState,
} from "./calls.repo.ts";
import { endCallWhenEveryBotLeft } from "./end-call.ts";
import { matchSpeaker, normalizeName } from "./speaker-names.ts";

type ReceiveDeps = Pick<Deps, "db" | "redis" | "clock" | "logger" | "calls" | "runLauncher">;

/** Who is speaking in the call now, by name, as the listening bot hears it; a stop or 30 s without one clears it. */
export const speakingKey = (callId: string) => `call-speaking:${callId}`;
const SPEAKING_MS = 30_000;
/** Who is in the meeting, by name, as the listening bot sees them join and leave; kept for the length of a long call. */
export const presentKey = (callId: string) => `call-present:${callId}`;
const PRESENT_MS = 8 * 3_600_000;
const announcedKey = (callAgentId: string) => `call-announced:${callAgentId}`;
/** #1043 (listening): a participant's name by their reference in the meeting, to name the lines of their audio. */
const participantKey = (callId: string, ref: string) => `call-participant:${callId}:${ref}`;

/** #1043 (listening): the name of the participant `ref` of the call, as the meeting showed it; null when not seen. */
export function participantName(deps: Pick<Deps, "redis">, callId: string, ref: string): Promise<string | null> {
  return deps.redis.get(participantKey(callId, ref));
}

/** #1043 (listening): whether `name` is the voice of one of the call's agents (its own bot, or another agent's). */
export async function isAgentVoiceInCall(
  deps: Pick<Deps, "db">,
  scope: WorkspaceScope,
  callId: string,
  name: string,
): Promise<boolean> {
  const found = await findCall(deps.db, scope, callId);
  const auth = found ? await starterOf(deps.db, scope, found) : null;
  if (!found || auth === null) return false;
  const agents = await listCallAgents(deps.db, scope, found.id);
  const names = await findAgentSummaries(
    deps.db,
    auth,
    agents.map((one) => one.agentId),
  );
  return [...names.values()].some((agent) => normalizeName(agent.name) === normalizeName(name));
}

/**
 * #1043: every bot of the call hears the same meeting; only one, the first brought that is still in it, is listened
 * to, so a line is written once whatever the number of agents.
 */
function listenerOf(agents: CallAgentRecord[]): CallAgentRecord | undefined {
  return agents.find((one) => one.state === "in_call") ?? agents.find((one) => one.state === "joining");
}

/**
 * #1043: what a verified webhook of the meeting bot changes. A line spoken by a person becomes a `call.utterance` of
 * the Room, written by the system with the speaker by name, and is returned for the call's workflow; a line of an
 * agent's own voice is not written again (its reply is already in the Room). A bot that is not ours, or of a call
 * that ended, changes nothing.
 */
export async function receiveMeetingBotEvent(
  deps: ReceiveDeps,
  event: MeetingBotEvent,
): Promise<{ callId: string; workspaceId: string; seq: number } | null> {
  if (event.kind === "ignored") return null;
  const self = await dangerouslyFindCallAgentByBotRef(deps.db, event.botRef);
  if (!self) return null;
  const scope: WorkspaceScope = { workspaceId: self.workspaceId };
  const found = await findCall(deps.db, scope, self.callId);
  if (found?.state !== "active") {
    // The call ended but this bot is still around (its leave was lost): take it out again; once out, forget it.
    if (event.kind === "state" && found) {
      if (event.state === "left" || event.state === "failed") await forgetBot(deps, event.botRef);
      else await leaveAgain(deps, event.botRef);
      await setCallAgentState(deps.db, scope, self.id, event.state);
    }
    return null;
  }

  if (event.kind === "state") {
    await setCallAgentState(deps.db, scope, self.id, event.state);
    if (event.state === "in_call") await announce(deps, scope, found.roomId, self);
    if (event.state === "left" || event.state === "failed") {
      await forgetBot(deps, event.botRef);
      await endCallWhenEveryBotLeft(deps, scope, found.id);
    }
    return null;
  }

  const agents = await listCallAgents(deps.db, scope, found.id);
  if (listenerOf(agents)?.id !== self.id) return null;
  const auth = await starterOf(deps.db, scope, found);
  if (auth === null) return null;
  const agentNames = await findAgentSummaries(
    deps.db,
    auth,
    agents.map((one) => one.agentId),
  );
  const isAgentVoice = (name: string) =>
    [...agentNames.values()].some((agent) => normalizeName(agent.name) === normalizeName(name));

  if ((event.kind === "presence" || event.kind === "speech") && event.participant.ref !== null) {
    // Every participant's name by reference, agents too: the listener skips an agent's audio by it.
    await deps.redis.putExpiring(
      participantKey(found.id, event.participant.ref),
      event.participant.name,
      PRESENT_MS / 1000,
    );
  }

  if (event.kind === "presence") {
    if (isAgentVoice(event.participant.name)) return null;
    const now = deps.clock.now().getTime();
    if (event.present) {
      await deps.redis.addToExpiringSet(presentKey(found.id), event.participant.name, now + PRESENT_MS, PRESENT_MS);
    } else {
      await deps.redis.removeFromExpiringSet(presentKey(found.id), event.participant.name);
    }
    return null;
  }

  if (event.kind === "speech") {
    if (isAgentVoice(event.participant.name)) return null;
    const now = deps.clock.now().getTime();
    if (event.speaking) {
      await deps.redis.addToExpiringSet(speakingKey(found.id), event.participant.name, now + SPEAKING_MS, SPEAKING_MS);
    } else {
      await deps.redis.removeFromExpiringSet(speakingKey(found.id), event.participant.name);
    }
    return null;
  }

  if (isAgentVoice(event.speaker.name)) return null;
  // #1043 (listening): while the call is heard from the listener's own audio, Meet's captions of the same speech are
  // not written twice; if that socket closed, or a transcription on it is down, the captions are the transcript again.
  if (
    event.source !== "audio" &&
    deps.calls?.transcriber !== undefined &&
    (await isCallHeardFromAudio(deps, self.id))
  ) {
    return null;
  }
  const memberIds = await listActiveMemberIds(deps.db, auth, found.roomId);
  const names = await findPeopleNames(deps.db, auth, memberIds);
  const userId = matchSpeaker(
    event.speaker.name,
    memberIds.flatMap((id) => {
      const name = names.get(id);
      return name === undefined ? [] : [{ userId: id, name }];
    }),
  );
  const appended = await appendEvent(
    deps,
    scope,
    {
      roomId: found.roomId,
      // The same line delivered again finds the event it already wrote.
      eventId: nameBasedUuid(`call.utterance:${found.id}:${event.key}`),
      type: "call.utterance",
      author: { type: "system" },
      payload: {
        callId: found.id,
        speaker: { name: event.speaker.name, ...(userId === undefined ? {} : { userId }) },
        text: event.text,
        durationMs: event.durationMs,
      },
    },
    { authorize: async () => ({ ok: true, value: undefined }) },
  );
  if (!appended.ok || appended.value.resent) return null;
  // Voice latency, first hop: Meet finalizes a caption a while after its speaker stopped; this is how long.
  const receivedAt = deps.clock.now().getTime();
  const captionEndedAt = event.startedAt + event.durationMs;
  deps.logger.info("call line received", {
    callId: toPublicId("call", found.id),
    seq: appended.value.event.seq,
    source: event.source ?? "captions",
    captionStartedAt: new Date(event.startedAt).toISOString(),
    captionDurationMs: event.durationMs,
    receivedAt: new Date(receivedAt).toISOString(),
    captionEndToReceivedMs: receivedAt - captionEndedAt,
  });
  return { callId: found.id, workspaceId: scope.workspaceId, seq: appended.value.event.seq };
}

/**
 * #1043: once in the meeting, each bot says in the meeting's chat who it is and where the call is written, so a
 * person outside the Room knows it is heard. Once per bot.
 */
async function announce(deps: ReceiveDeps, scope: WorkspaceScope, roomId: string, self: CallAgentRecord) {
  const services = deps.calls;
  if (services === undefined || self.botRef === null) return;
  // Atomic: two `in_call` delivered at once announce once.
  const now = deps.clock.now().getTime();
  if (!(await deps.redis.addToExpiringSet(announcedKey(self.id), "1", now + 86_400_000, 86_400_000))) return;
  const found = await findCall(deps.db, scope, self.callId);
  const auth = found ? await starterOf(deps.db, scope, found) : null;
  if (auth === null) return;
  const roster = await findRoomRoster(deps, auth, roomId);
  const agent = (await findAgentSummaries(deps.db, auth, [self.agentId])).get(self.agentId);
  const text =
    `Hi, I'm ${agent?.name ?? "an agent"} from Ágora. This call is transcribed into the Room "${roster?.name ?? ""}". ` +
    `Say my name to ask me something.`;
  try {
    await services.meetingBot.sendChat(self.botRef, text);
  } catch (error) {
    deps.logger.warn("call bot announcement failed", {
      callId: toPublicId("call", self.callId),
      ...errorFields(error),
    });
  }
}

/** ADR-0118: nothing of the call stays in the meeting bot once its bot is out. Best effort: it may not have ended yet. */
async function forgetBot(deps: ReceiveDeps, botRef: string) {
  try {
    await deps.calls?.meetingBot.forget(botRef);
  } catch (error) {
    // Usually not ended yet: the `ended` state that follows forgets it.
    deps.logger.debug("call bot not forgotten yet", errorFields(error));
  }
}

async function leaveAgain(deps: ReceiveDeps, botRef: string) {
  try {
    await deps.calls?.meetingBot.leave(botRef);
  } catch (error) {
    deps.logger.warn("call bot leave failed again", errorFields(error));
  }
}
