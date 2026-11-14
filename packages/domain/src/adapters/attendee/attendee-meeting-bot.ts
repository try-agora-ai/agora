import { createHmac, timingSafeEqual } from "node:crypto";
import {
  type MeetingBot,
  MeetingBotError,
  type MeetingBotEvent,
  type MeetingBotState,
} from "../../ports/meeting-bot.ts";

// #1043 (ADR-0118): the MeetingBot on Attendee, self-hosted, called over HTTP: no SDK, so no dependency. The bot hears
// the call through Google Meet's own captions in Portuguese, records nothing, and speaks by playing an mp3, or (#1043,
// voice latency) by PCM streamed on its realtime audio socket.

type AttendeeOptions = {
  /** Where Attendee's API is: `http://localhost:8100` in development. */
  baseUrl: string;
  apiKey: string;
  /** The project's webhook secret, base64, as Attendee shows it. */
  webhookSecret: string;
  /** The language of the meeting's captions. */
  captionsLanguage?: string;
  /**
   * #1043 (phase 3, ADR-0118): sign the bot in to the agent's own Google account when the meeting requires it (a
   * meeting of a personal account, or one closed to anonymous guests). Each agent has an Attendee login group named by
   * `loginGroupOf`, set up with its account; off when absent.
   */
  googleLogin?: { loginGroupOf: (botName: string) => string };
};

/** Attendee's states, as one of ours. */
const STATES: Record<string, MeetingBotState> = {
  ready: "joining",
  scheduled: "joining",
  staged: "joining",
  joining: "joining",
  waiting_room: "waiting_room",
  joined_not_recording: "in_call",
  joined_recording: "in_call",
  joined_recording_paused: "in_call",
  joined_recording_permission_denied: "in_call",
  leaving: "left",
  post_processing: "left",
  ended: "left",
  data_deleted: "left",
  fatal_error: "failed",
};

/**
 * Attendee signs the JSON with its keys sorted and no spaces (Python's `json.dumps(sort_keys=True,
 * separators=(",", ":"), ensure_ascii=False)`), HMAC-SHA256 with the decoded secret, in base64.
 */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, inner]) => [key, canonical(inner)]),
    );
  }
  return value;
}

export function signAttendeePayload(payload: unknown, secret: string): string {
  return createHmac("sha256", Buffer.from(secret, "base64"))
    .update(JSON.stringify(canonical(payload)), "utf8")
    .digest("base64");
}

/** The sample rates of Attendee's per-participant audio (8 and 16 kHz), and 24 kHz, its mixed audio's top rate. */
const PARTICIPANT_AUDIO_RATES = new Set([8_000, 16_000, 24_000]);

const str = (value: unknown): string | null => (typeof value === "string" ? value : null);
const num = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);
const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const record = (value: unknown): Record<string, unknown> | null => (isRecord(value) ? value : null);

/** The webhook's body, already verified, as one of our events; anything else is ignored. */
function translate(body: Record<string, unknown>): MeetingBotEvent {
  const botRef = str(body.bot_id);
  const data = record(body.data);
  if (botRef === null || data === null) return { kind: "ignored" };
  switch (body.trigger) {
    case "transcript.update": {
      const text = str(record(data.transcription)?.transcript)?.trim();
      const name = str(data.speaker_name);
      const startedAt = num(data.timestamp_ms);
      if (!text || name === null || startedAt === null) return { kind: "ignored" };
      const ref = str(data.speaker_uuid);
      return {
        kind: "utterance",
        botRef,
        key: `${botRef}:${ref ?? name}:${startedAt}`,
        speaker: { name, ref },
        text,
        startedAt,
        durationMs: Math.max(0, Math.round(num(data.duration_ms) ?? 0)),
      };
    }
    case "bot.state_change": {
      const state = STATES[str(data.new_state) ?? ""];
      return state === undefined ? { kind: "ignored" } : { kind: "state", botRef, state };
    }
    case "participant_events.speech_start_stop": {
      const type = str(data.event_type);
      const name = str(data.participant_name);
      if (name === null || (type !== "speech_start" && type !== "speech_stop")) return { kind: "ignored" };
      return {
        kind: "speech",
        botRef,
        speaking: type === "speech_start",
        participant: { name, ref: str(data.participant_uuid) },
      };
    }
    case "participant_events.join_leave": {
      const type = str(data.event_type);
      const name = str(data.participant_name);
      if (name === null || (type !== "join" && type !== "leave")) return { kind: "ignored" };
      return {
        kind: "presence",
        botRef,
        present: type === "join",
        participant: { name, ref: str(data.participant_uuid) },
      };
    }
    default:
      return { kind: "ignored" };
  }
}

export function createAttendeeMeetingBot(options: AttendeeOptions): MeetingBot {
  const api = `${options.baseUrl.replace(/\/$/, "")}/api/v1`;
  const headers = { authorization: `Token ${options.apiKey}`, "content-type": "application/json" };

  async function call(
    operation: MeetingBotError["operation"],
    path: string,
    body: unknown,
    method: "POST" | "DELETE" = "POST",
  ): Promise<unknown> {
    let response: Response;
    try {
      response = await fetch(`${api}${path}`, {
        method,
        headers,
        ...(method === "POST" ? { body: JSON.stringify(body) } : {}),
      });
    } catch {
      throw new MeetingBotError(operation, null);
    }
    // The body may carry the meeting's content or the vendor's message about it: never read into an error (ADR-0014).
    if (!response.ok) {
      await response.body?.cancel();
      throw new MeetingBotError(operation, response.status);
    }
    return response.json().catch(() => null);
  }

  return {
    async join({ meetingUrl, botName, webhookUrl, joinAt, otherBotNames, audioUrl, participantAudio }) {
      const created = record(
        await call("join", "/bots", {
          meeting_url: meetingUrl,
          bot_name: botName,
          ...(joinAt === undefined ? {} : { join_at: joinAt.toISOString() }),
          // The call lives in the Room's log; Attendee keeps no recording of it.
          recording_settings: { format: "none" },
          // #1043: every wait of a bot is bounded, so a bot that cannot get in, or stays alone, never runs on and on.
          automatic_leave_settings: {
            waiting_room_timeout_seconds: 300,
            wait_for_host_to_start_meeting_timeout_seconds: 600,
            enable_closed_captions_timeout_seconds: 120,
            only_participant_in_meeting_timeout_seconds: 60,
            max_uptime_seconds: 3 * 3600,
            // The other agents' bots do not keep a bot in a meeting the people left.
            // Whole names: Attendee matches a keyword of several words as a sequence, and a single word ("de") would
            // make a person count as a bot.
            ...(otherBotNames.length > 0 ? { bot_keywords: otherBotNames } : {}),
          },
          ...(options.googleLogin === undefined
            ? {}
            : {
                google_meet_settings: {
                  use_login: true,
                  login_mode: "only_if_required",
                  login_group_name: options.googleLogin.loginGroupOf(botName),
                },
              }),
          // #1043 (voice latency): the bot opens this socket to the API, sends the meeting's audio on it (16 kHz, unused
          // for now) and plays what comes back as it comes, instead of a whole mp3 uploaded at once.
          // #1043 (listening): each participant's audio too, on the same socket (Attendee shares one client for one URL).
          ...(audioUrl === undefined
            ? {}
            : {
                websocket_settings: {
                  audio: { url: audioUrl, sample_rate: 16_000 },
                  ...(participantAudio === true
                    ? { per_participant_audio: { url: audioUrl, sample_rate: 16_000 } }
                    : {}),
                },
              }),
          transcription_settings: {
            meeting_closed_captions: { google_meet_language: options.captionsLanguage ?? "pt-BR" },
          },
          webhooks: [
            {
              url: webhookUrl,
              triggers: [
                "bot.state_change",
                "transcript.update",
                "participant_events.speech_start_stop",
                "participant_events.join_leave",
              ],
            },
          ],
        }),
      );
      const botRef = str(created?.id);
      if (botRef === null) throw new MeetingBotError("join", null);
      return { botRef };
    },
    async leave(botRef) {
      try {
        await call("leave", `/bots/${encodeURIComponent(botRef)}/leave`, {});
        return;
      } catch (error) {
        // A bot that already left, or that is only scheduled, answers that it is not in a state to leave.
        if (!(error instanceof MeetingBotError && error.status === 400)) throw error;
      }
      try {
        // A scheduled bot is deleted instead, so it never joins.
        await call("leave", `/bots/${encodeURIComponent(botRef)}`, null, "DELETE");
      } catch (error) {
        if (error instanceof MeetingBotError && (error.status === 400 || error.status === 404)) return;
        throw error;
      }
    },
    audioMessage({ pcm, sampleRate }) {
      // Attendee's RealtimeAudioOutputManager: 16-bit mono PCM at 8, 16 or 24 kHz, played in 100 ms slices.
      return JSON.stringify({
        trigger: "realtime_audio.bot_output",
        data: { chunk: Buffer.from(pcm).toString("base64"), sample_rate: sampleRate },
      });
    },
    readAudioMessage(raw) {
      let body: unknown;
      try {
        body = JSON.parse(raw);
      } catch {
        return null;
      }
      const message = record(body);
      const data = record(message?.data);
      if (message?.trigger !== "realtime_audio.per_participant" || data === null) return null;
      const participantRef = str(data.participant_uuid);
      const chunk = str(data.chunk);
      const sampleRate = num(data.sample_rate);
      const at = num(data.timestamp_ms);
      // #1043 (review): only the rates Attendee sends; anything else (zero, negative, fractional) never reaches the VAD.
      if (participantRef === null || chunk === null || sampleRate === null || at === null) return null;
      if (!PARTICIPANT_AUDIO_RATES.has(sampleRate)) return null;
      return { participantRef, pcm: new Uint8Array(Buffer.from(chunk, "base64")), sampleRate, at };
    },
    async playAudio(botRef, mp3) {
      await call("play_audio", `/bots/${encodeURIComponent(botRef)}/output_audio`, {
        type: "audio/mp3",
        data: Buffer.from(mp3).toString("base64"),
      });
    },
    async state(botRef) {
      let response: Response;
      try {
        response = await fetch(`${api}/bots/${encodeURIComponent(botRef)}`, { headers });
      } catch {
        throw new MeetingBotError("state", null);
      }
      if (response.status === 404) return null;
      if (!response.ok) {
        await response.body?.cancel();
        throw new MeetingBotError("state", response.status);
      }
      const body = record(await response.json().catch(() => null));
      return STATES[str(body?.state) ?? ""] ?? null;
    },
    async forget(botRef) {
      await call("forget", `/bots/${encodeURIComponent(botRef)}/delete_data`, {});
    },
    async sendChat(botRef, text) {
      await call("send_chat", `/bots/${encodeURIComponent(botRef)}/send_chat_message`, { message: text });
    },
    readWebhook(rawBody, { signature }) {
      if (signature === null) return null;
      let body: unknown;
      try {
        body = JSON.parse(rawBody);
      } catch {
        return null;
      }
      const parsed = record(body);
      if (parsed === null) return null;
      const expected = Buffer.from(signAttendeePayload(parsed, options.webhookSecret));
      const given = Buffer.from(signature);
      if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
      return translate(parsed);
    },
  };
}
