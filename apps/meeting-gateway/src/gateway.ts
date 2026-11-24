import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { Logger } from "@agora/domain/logger";
import { errorFields } from "@agora/domain/logger";
import { asksToLeave, onlyBotsBesides } from "./meeting-rules.ts";
import { meetingMinutes } from "./metering/meeting-minutes.ts";
import type { AgoraApi, GatewayState, MeetingAssignment } from "./ports/agora-api.ts";
import type { CallChannel, ChannelConnection } from "./ports/call-channel.ts";
import { type Meeting, type MeetingBrowser, MeetingJoinError } from "./ports/meeting-browser.ts";

// #1243 (ADR-0144): the meeting gateway attends one meeting at a time. It joins the call's room of the call media as
// `meeting_<call>`, asks to join the meeting as "<Agent> (Ágora IA)", and carries the audio both ways: the meeting
// into the room, the agents' voices into the meeting. It tells the API where it is on every change and every few
// seconds, and leaves when the meeting ends, when only bots stay, when someone asks in the chat, when the API asks, or
// at the longest a meeting is attended. It logs ids, states and times only: never what is said, written or who is there.

export type GatewayTimes = {
  /** The most the host may take to let the guest in (10 minutes, #1243). */
  lobbyMs: number;
  /** The longest a meeting is attended. */
  maxMs: number;
  /** How often the gateway tells the API where it is, and hears whether to leave. */
  reportMs: number;
  /** How long the guest stays with only bots (or no one) before it leaves. */
  aloneMs: number;
};

/** #1339: how many times the last minutes of a meeting are sent, and the wait before each new try (times the try). */
const FINAL_USAGE_ATTEMPTS = 3;
const FINAL_USAGE_RETRY_MS = 1_000;

/** Why the gateway went out of a meeting it was in. */
type LeaveReason =
  | "lobby_timeout"
  | "meeting_ended"
  | "only_bots"
  | "asked_in_chat"
  | "asked_by_api"
  | "out_of_credits"
  | "max_duration"
  | "shutdown"
  | "notice_failed";

export type Gateway = {
  /** Attends the meeting to its end; never throws: what fails ends as `failed`, told to the API. */
  attend(assignment: MeetingAssignment, stop: AbortSignal): Promise<void>;
};

export function createGateway(deps: {
  api: AgoraApi;
  browser: MeetingBrowser;
  channel: CallChannel;
  logger: Logger;
  now: () => number;
  times: GatewayTimes;
  /** Where each meeting's browser profile is made, and deleted at its end. */
  profileRoot: string;
}): Gateway {
  const { api, logger, now, times } = deps;
  return {
    async attend(assignment, stop) {
      const callId = assignment.callId;
      const startedAt = now();
      const quit = new AbortController();
      const left: { reason: LeaveReason | null } = { reason: null };
      const leave = (reason: LeaveReason) => {
        if (left.reason !== null) return;
        left.reason = reason;
        quit.abort();
      };
      // Read through a call: the reason is set by listeners, which the compiler's narrowing does not see.
      const leftFor = (): LeaveReason | null => left.reason;
      let state: GatewayState = "joining";
      const report = async (next: GatewayState) => {
        if (next !== state) logger.info("meeting state", { callId, state: next, ms: now() - startedAt });
        state = next;
        try {
          const answer = await api.report(callId, next);
          if (answer.leave) leave("asked_by_api");
        } catch (error) {
          // The next report tries again; a gateway the API stops hearing from is taken as gone.
          logger.warn("meeting state not reported", { callId, state: next, ...errorFields(error) });
        }
      };
      // #1339 (ADR-0155): the minutes in the meeting, sent as each one ends and all at the end; a report that fails
      // keeps them for the next one (the API writes each minute once).
      const minutes = meetingMinutes();
      let unsent: Array<{ windowStart: string; ms: number }> = [];
      let sendingUsage: Promise<void> | null = null;
      const sendUsage = async (all: boolean) => {
        while (sendingUsage !== null) await sendingUsage;
        unsent.push(...minutes.take(now(), all));
        if (unsent.length === 0) return;
        const batch = [...unsent];
        sendingUsage = api
          .reportUsage(callId, { windows: batch })
          .then((answer) => {
            unsent = unsent.slice(batch.length);
            if (answer?.leave === true) leave("out_of_credits");
          })
          .catch((error: unknown) => {
            logger.warn("meeting usage not reported", { callId, minutes: unsent.length, ...errorFields(error) });
          })
          .finally(() => {
            sendingUsage = null;
          });
        await sendingUsage;
      };
      const onStop = () => leave("shutdown");
      stop.addEventListener("abort", onStop);
      if (stop.aborted) leave("shutdown");
      let aloneSince: number | null = null;
      const heartbeat = setInterval(() => {
        if (aloneSince !== null && now() - aloneSince >= times.aloneMs) leave("only_bots");
        void report(state);
        void sendUsage(false);
      }, times.reportMs);
      const ceiling = setTimeout(() => leave("max_duration"), times.maxMs);
      // #1243: the host has `lobbyMs` from the moment the guest is at the door; past it, the guest was not let in.
      let lobbyTimer: ReturnType<typeof setTimeout> | undefined;
      // #1243: nothing of the meeting reaches the call's room (audio, who is there, who speaks), and no agent speaks
      // in it, before the notice was confirmed in the meeting's chat.
      let noticed = false;
      let lastPeople: string[] | null = null;
      let profileDir: string | null = null;
      let room: ChannelConnection | null = null;
      let meeting: Meeting | null = null;
      try {
        await report("joining");
        profileDir = await mkdtemp(join(deps.profileRoot, "meeting-"));
        const joinedRoom = await deps.channel.join({
          url: assignment.livekit.url,
          token: assignment.livekit.token,
          listener: {
            agentAudio: (identity, audio) => {
              if (noticed) meeting?.play(identity, audio);
            },
          },
        });
        room = joinedRoom;
        const send = (message: Parameters<ChannelConnection["send"]>[0]) => {
          joinedRoom
            .send(message)
            .catch((error) => logger.warn("meeting message not sent", { callId, ...errorFields(error) }));
        };
        const lobbyAt: { at: number | null } = { at: null };
        meeting = await deps.browser.join({
          url: assignment.meetingUrl,
          name: assignment.name,
          profileDir,
          lobbyMs: times.lobbyMs,
          signal: quit.signal,
          listener: {
            lobby: () => {
              if (lobbyAt.at === null) {
                lobbyAt.at = now();
                lobbyTimer = setTimeout(() => leave("lobby_timeout"), times.lobbyMs);
              }
              void report("lobby");
            },
            audio: (audio) => {
              if (noticed) joinedRoom.publish(audio);
            },
            participants: (people) => {
              aloneSince = onlyBotsBesides(people) ? (aloneSince ?? now()) : null;
              lastPeople = people.filter((one) => !one.self).map((one) => one.name);
              if (noticed) send({ type: "participants", at: now(), names: lastPeople });
            },
            speaking: (change) => {
              if (noticed) send({ type: "speaking", at: now(), ...change });
            },
            chat: (text) => {
              if (asksToLeave(text)) leave("asked_in_chat");
            },
          },
        });
        clearTimeout(lobbyTimer);
        if (left.reason !== null) {
          // Let in after the gateway already gave up (the lobby's time, the API, the chat, a shutdown): it goes at
          // once, with no notice and nothing carried, as if it had never been let in.
          await meeting.leave();
          const outcome = left.reason === "lobby_timeout" ? "denied" : "left";
          logger.info("meeting not joined", { callId, outcome, code: left.reason, ms: now() - startedAt });
          await report(outcome);
          return;
        }
        logger.info("meeting joined", {
          callId,
          joinMs: now() - startedAt,
          lobbyMs: lobbyAt.at === null ? 0 : now() - lobbyAt.at,
        });
        await report("in_call");
        minutes.start(now());
        try {
          // #1243: the notice has no setting to turn it off; a meeting the gateway cannot tell is one it does not stay in.
          await meeting.sendChat(assignment.notice);
          noticed = true;
          if (lastPeople !== null) send({ type: "participants", at: now(), names: lastPeople });
        } catch (error) {
          logger.warn("meeting notice not sent", { callId, ...errorFields(error) });
          leave("notice_failed");
        }
        const ended = meeting.ended.then(() => leave("meeting_ended"));
        const roomClosed = joinedRoom.closed.then(() => leave("shutdown"));
        await Promise.race([ended, roomClosed, untilAborted(quit.signal)]);
        const reason = leftFor() ?? "meeting_ended";
        await meeting.leave();
        // #1339: out of the meeting now; what the API takes to hear it is not time in it.
        minutes.stop(now());
        logger.info("meeting left", { callId, reason, ms: now() - startedAt });
        await report(reason === "notice_failed" ? "failed" : "left");
      } catch (error) {
        if (left.reason === "lobby_timeout" && meeting === null) {
          // The host did not let the guest in within the time: a refusal, as the library's own lobby timeout is.
          logger.info("meeting not joined", {
            callId,
            outcome: "denied",
            code: "lobby-timeout",
            ms: now() - startedAt,
          });
          await report("denied");
        } else if (left.reason !== null && meeting === null) {
          // Asked to go (the API, the chat, a shutdown) before the host let the guest in.
          logger.info("meeting left", { callId, reason: left.reason, ms: now() - startedAt });
          await report("left");
        } else if (error instanceof MeetingJoinError) {
          logger.info("meeting not joined", {
            callId,
            outcome: error.outcome,
            code: error.code,
            ms: now() - startedAt,
          });
          await report(error.outcome);
        } else {
          logger.warn("meeting failed", { callId, ...errorFields(error) });
          await meeting?.leave().catch(() => undefined);
          minutes.stop(now());
          await report("failed");
        }
      } finally {
        clearInterval(heartbeat);
        minutes.stop(now());
        // #1339: the last minutes have no heartbeat after them: a report that fails is tried again a few times.
        for (let attempt = 0; attempt < FINAL_USAGE_ATTEMPTS; attempt += 1) {
          if (attempt > 0) await sleep(FINAL_USAGE_RETRY_MS * attempt);
          await sendUsage(true);
          if (unsent.length === 0) break;
        }
        if (unsent.length > 0) logger.warn("meeting usage lost", { callId, minutes: unsent.length });
        clearTimeout(ceiling);
        clearTimeout(lobbyTimer);
        stop.removeEventListener("abort", onStop);
        await room?.leave().catch(() => undefined);
        // #1243: one profile per meeting, deleted at its end: nothing of a meeting is left for the next.
        if (profileDir !== null) await rm(profileDir, { recursive: true, force: true });
      }
    },
  };
}

function untilAborted(signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
}
