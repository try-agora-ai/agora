import { expect, it, vi } from "vitest";
import { createAttendeeMeetingBot, signAttendeePayload } from "./attendee-meeting-bot.ts";

const SECRET = Buffer.from("a-secret-of-thirty-two-bytes!!!!").toString("base64");
const bot = createAttendeeMeetingBot({ baseUrl: "http://attendee.test", apiKey: "k", webhookSecret: SECRET });

const transcript = {
  idempotency_key: "11111111-1111-4111-8111-111111111111",
  bot_id: "bot_abc",
  bot_metadata: null,
  trigger: "transcript.update",
  data: {
    speaker_name: "Ana Lima",
    speaker_uuid: "spaces/x/devices/1",
    speaker_user_uuid: null,
    speaker_is_host: true,
    timestamp_ms: 1_700_000_000_000,
    duration_ms: 2300,
    transcription: { transcript: " Atlas, qual é o prazo? " },
  },
};

// Python's json.dumps(sort_keys=True, separators=(",", ":"), ensure_ascii=False) of `transcript`, signed as Attendee
// signs it: the canonical form must match byte for byte, accents included.
it("signs the canonical JSON as Attendee does, with keys sorted at every level and no escapes", () => {
  const raw = JSON.stringify(transcript);
  const event = bot.readWebhook(raw, { signature: signAttendeePayload(JSON.parse(raw), SECRET) });
  expect(event).toEqual({
    kind: "utterance",
    botRef: "bot_abc",
    key: "bot_abc:spaces/x/devices/1:1700000000000",
    speaker: { name: "Ana Lima", ref: "spaces/x/devices/1" },
    text: "Atlas, qual é o prazo?",
    startedAt: 1_700_000_000_000,
    durationMs: 2300,
  });
});

// fails if: a webhook with a missing, wrong or forged signature is read
it.each<[string, string | null]>([
  ["missing", null],
  ["of another secret", signAttendeePayload(transcript, Buffer.from("x".repeat(32)).toString("base64"))],
  ["of another body", signAttendeePayload({ ...transcript, bot_id: "bot_other" }, SECRET)],
])("refuses a signature %s", (_name, signature) => {
  expect(bot.readWebhook(JSON.stringify(transcript), { signature })).toBeNull();
});

const signed = (body: object) =>
  bot.readWebhook(JSON.stringify(body), { signature: signAttendeePayload(body, SECRET) });

it.each<[string, object, object]>([
  [
    "joined",
    { new_state: "joined_recording", old_state: "joining" },
    { kind: "state", botRef: "bot_abc", state: "in_call" },
  ],
  ["waiting room", { new_state: "waiting_room" }, { kind: "state", botRef: "bot_abc", state: "waiting_room" }],
  ["ended", { new_state: "ended" }, { kind: "state", botRef: "bot_abc", state: "left" }],
  ["fatal", { new_state: "fatal_error" }, { kind: "state", botRef: "bot_abc", state: "failed" }],
])("a state change %s", (_name, data, expected) => {
  expect(signed({ bot_id: "bot_abc", trigger: "bot.state_change", data })).toEqual(expected);
});

it("speech and presence of a participant", () => {
  const participant = { participant_name: "Bruno", participant_uuid: "p1" };
  expect(
    signed({
      bot_id: "b",
      trigger: "participant_events.speech_start_stop",
      data: { ...participant, event_type: "speech_start" },
    }),
  ).toEqual({ kind: "speech", botRef: "b", speaking: true, participant: { name: "Bruno", ref: "p1" } });
  expect(
    signed({ bot_id: "b", trigger: "participant_events.join_leave", data: { ...participant, event_type: "leave" } }),
  ).toEqual({ kind: "presence", botRef: "b", present: false, participant: { name: "Bruno", ref: "p1" } });
});

it("ignores an empty line and a trigger it does not use", () => {
  const empty = { ...transcript, data: { ...transcript.data, transcription: { transcript: "  " } } };
  expect(signed(empty)).toEqual({ kind: "ignored" });
  expect(signed({ bot_id: "b", trigger: "chat_messages.update", data: {} })).toEqual({ kind: "ignored" });
});

// fails if: a bot is sent without bounded waits, records the meeting, or signs in when no login is configured
it("sends a bot that records nothing, has every wait bounded, and signs in only when configured", async () => {
  const bodies: unknown[] = [];
  const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
    bodies.push(JSON.parse(String(init?.body)));
    return new Response(JSON.stringify({ id: "bot_new" }), { status: 201 });
  });
  const join = {
    meetingUrl: "https://meet.google.com/abc-defg-hij",
    botName: "Atlas",
    webhookUrl: "http://api/hook",
    otherBotNames: ["Scout Bot"],
  };
  expect(await bot.join(join)).toEqual({ botRef: "bot_new" });
  const signedIn = createAttendeeMeetingBot({
    baseUrl: "http://attendee.test",
    apiKey: "k",
    webhookSecret: SECRET,
    googleLogin: { loginGroupOf: (name) => `agent-${name}` },
  });
  await signedIn.join(join);
  fetchSpy.mockRestore();
  expect(bodies[0]).toMatchObject({
    bot_name: "Atlas",
    recording_settings: { format: "none" },
    automatic_leave_settings: {
      waiting_room_timeout_seconds: 300,
      only_participant_in_meeting_timeout_seconds: 60,
      max_uptime_seconds: 10_800,
      bot_keywords: ["Scout Bot"],
    },
  });
  expect(bodies[0]).not.toHaveProperty("google_meet_settings");
  expect(bodies[1]).toMatchObject({
    google_meet_settings: { use_login: true, login_mode: "only_if_required", login_group_name: "agent-Atlas" },
  });
});

// fails if: a bot with an audio socket is not told where to open it, one without is, or the agent's voice is not in
// the message Attendee reads on that socket (#1043, voice latency)
it("sends a bot its realtime audio socket only when given one, and frames PCM as Attendee's bot output", async () => {
  const bodies: Array<Record<string, unknown>> = [];
  const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
    bodies.push(JSON.parse(String(init?.body)));
    return new Response(JSON.stringify({ id: "bot_new" }), { status: 201 });
  });
  const join = {
    meetingUrl: "https://meet.google.com/abc-defg-hij",
    botName: "Atlas",
    webhookUrl: "http://api/hook",
    otherBotNames: [],
  };
  await bot.join({ ...join, audioUrl: "wss://api.test/internal/meeting-bot/audio/t0k3n" });
  await bot.join(join);
  fetchSpy.mockRestore();

  expect(bodies[0]?.websocket_settings).toEqual({
    audio: { url: "wss://api.test/internal/meeting-bot/audio/t0k3n", sample_rate: 16_000 },
  });
  expect(bodies[1]).not.toHaveProperty("websocket_settings");
  expect(JSON.parse(bot.audioMessage?.({ pcm: new Uint8Array([1, 2, 3, 4]), sampleRate: 24_000 }) ?? "null")).toEqual({
    trigger: "realtime_audio.bot_output",
    data: { chunk: "AQIDBA==", sample_rate: 24_000 },
  });
});

// fails if: a listening bot is not asked for each participant's audio on its socket, a bot that does not listen is, or
// a participant's audio is not read with who it is (#1043, listening)
it("asks a listening bot for each participant's audio, and reads it with the participant's reference", async () => {
  const bodies: Array<Record<string, unknown>> = [];
  const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
    bodies.push(JSON.parse(String(init?.body)));
    return new Response(JSON.stringify({ id: "bot_new" }), { status: 201 });
  });
  const join = {
    meetingUrl: "https://meet.google.com/abc-defg-hij",
    botName: "Atlas",
    webhookUrl: "http://api/hook",
    otherBotNames: [],
    audioUrl: "wss://api.test/internal/meeting-bot/audio/t0k3n",
  };
  await bot.join({ ...join, participantAudio: true });
  await bot.join(join);
  fetchSpy.mockRestore();

  expect(bodies[0]?.websocket_settings).toEqual({
    audio: { url: join.audioUrl, sample_rate: 16_000 },
    per_participant_audio: { url: join.audioUrl, sample_rate: 16_000 },
  });
  expect(bodies[1]?.websocket_settings).toEqual({ audio: { url: join.audioUrl, sample_rate: 16_000 } });
  const frame = {
    trigger: "realtime_audio.per_participant",
    bot_id: "bot_new",
    data: {
      participant_uuid: "spaces/x/devices/7",
      chunk: "AQIDBA==",
      timestamp_ms: 1_700_000_000_000,
      sample_rate: 16_000,
    },
  };
  expect(bot.readAudioMessage?.(JSON.stringify(frame))).toEqual({
    participantRef: "spaces/x/devices/7",
    pcm: new Uint8Array([1, 2, 3, 4]),
    sampleRate: 16_000,
    at: 1_700_000_000_000,
  });
  const mixed = { trigger: "realtime_audio.mixed", data: { chunk: "AQI=", sample_rate: 16_000, timestamp_ms: 1 } };
  expect(bot.readAudioMessage?.(JSON.stringify(mixed))).toBeNull();
  expect(bot.readAudioMessage?.("not json")).toBeNull();
});

// fails if: a frame with a sample rate the VAD cannot frame (zero makes a frame of 0 bytes, and the VAD never consumes
// its buffer) reaches the listener (#1043, review)
it.each(["0", "-16000", "16000.5", "1e999", "44100", '"16000"'])(
  "drops a participant frame at sample_rate %s",
  (rate) => {
    const raw = `{"trigger":"realtime_audio.per_participant","data":{"participant_uuid":"p","chunk":"AAAA","timestamp_ms":1,"sample_rate":${rate}}}`;

    expect(bot.readAudioMessage?.(raw)).toBeNull();
  },
);
