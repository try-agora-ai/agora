import {
  AudioFrame,
  AudioSource,
  AudioStream,
  dispose,
  LocalAudioTrack,
  type RemoteParticipant,
  type RemoteTrack,
  type RemoteTrackPublication,
  Room,
  RoomEvent,
  TrackKind,
  TrackPublishOptions,
  TrackSource,
} from "@livekit/rtc-node";
import type { AgentVoice, Hearing, MediaConnection, MediaRoom } from "../../ports/media-room.ts";

/** The rate the tracks are read at: the transcriber's own, so nothing is resampled on our side. */
const SAMPLE_RATE = 24_000;
/** #1217: the voice is the realtime voice's own rate too; a frame of 100 ms is put in the source at a time. */
const FRAME_MS = 100;
/** How much of the voice is buffered ahead: enough to ride out a slow chunk, little to drop when cut. */
const QUEUE_MS = 400;

/**
 * #1216 (ADR-0140): a participant of a call's room on a LiveKit server, through `@livekit/rtc-node` (Apache 2.0). It
 * takes no track by itself: the one that listens subscribes to the audio of whom `hearing.wants`, and reads it as
 * mono PCM at 24 kHz, and (#1255) hears the room's data messages; the others receive nothing.
 */
export function createLiveKitMediaRoom(): MediaRoom {
  return {
    async join({ url, token, hearing }): Promise<MediaConnection> {
      const room = new Room();
      const closed = Promise.withResolvers<void>();
      room.on(RoomEvent.Disconnected, () => closed.resolve());
      if (hearing !== undefined) listen(room, hearing);
      await room.connect(url, token, { autoSubscribe: false, dynacast: false });
      let voice: AgentVoice;
      try {
        voice = await publishVoice(room);
      } catch (error) {
        await room.disconnect();
        throw error;
      }
      if (hearing !== undefined) {
        // Who was in before this participant: their tracks were published before it could see them.
        for (const participant of room.remoteParticipants.values()) {
          for (const publication of participant.trackPublications.values()) take(hearing, publication, participant);
        }
      }
      return {
        voice,
        closed: closed.promise,
        async leave() {
          await room.disconnect();
          closed.resolve();
        },
      };
    },
    close: dispose,
  };
}

/**
 * #1217: the agent's track, published as its microphone (the only source its token allows). Silence until it plays;
 * `cut` drops what is buffered, so the agent stops within a frame.
 */
async function publishVoice(room: Room): Promise<AgentVoice> {
  const participant = room.localParticipant;
  if (participant === undefined) throw new Error("Not in the room");
  const source = new AudioSource(SAMPLE_RATE, 1, QUEUE_MS);
  const track = LocalAudioTrack.createAudioTrack("voice", source);
  await participant.publishTrack(track, new TrackPublishOptions({ source: TrackSource.SOURCE_MICROPHONE }));
  const samplesPerFrame = (SAMPLE_RATE * FRAME_MS) / 1000;
  let cuts = 0;
  let cutNow = Promise.withResolvers<void>();
  return {
    async play(pcm, sampleRate) {
      if (sampleRate !== SAMPLE_RATE) throw new Error(`The voice plays ${SAMPLE_RATE} Hz, not ${sampleRate} Hz`);
      const samples = new Int16Array(Math.floor(pcm.byteLength / 2));
      const view = new DataView(pcm.buffer, pcm.byteOffset, samples.length * 2);
      for (let i = 0; i < samples.length; i += 1) samples[i] = view.getInt16(i * 2, true);
      const cut = cuts;
      for (let start = 0; start < samples.length && cut === cuts; start += samplesPerFrame) {
        const frame = samples.subarray(start, Math.min(samples.length, start + samplesPerFrame));
        await source.captureFrame(new AudioFrame(frame, SAMPLE_RATE, 1, frame.length));
      }
    },
    finished: () => Promise.race([source.waitForPlayout(), cutNow.promise]),
    cut() {
      cuts += 1;
      source.clearQueue();
      cutNow.resolve();
      cutNow = Promise.withResolvers<void>();
    },
  };
}

function take(hearing: Hearing, publication: RemoteTrackPublication, participant: RemoteParticipant) {
  if (publication.kind === TrackKind.KIND_AUDIO && hearing.wants(participant.identity)) publication.setSubscribed(true);
}

function listen(room: Room, hearing: Hearing) {
  room.on(RoomEvent.TrackPublished, (publication, participant) => take(hearing, publication, participant));
  room.on(RoomEvent.TrackSubscribed, (track: RemoteTrack, _publication, participant) => {
    if (track.kind !== TrackKind.KIND_AUDIO) return;
    // A track that breaks while read is as good as gone: the person is heard again when it comes back.
    read(track, participant.identity, hearing).catch(() => hearing.gone(participant.identity, "broken"));
  });
  room.on(RoomEvent.TrackUnsubscribed, (_track, _publication, participant) => hearing.gone(participant.identity));
  room.on(RoomEvent.ParticipantDisconnected, (participant) => hearing.gone(participant.identity));
  // #1255: who speaks in an external meeting, from its gateway; data of no participant (the server's) is not taken.
  room.on(RoomEvent.DataReceived, (payload, participant, _kind, topic) => {
    if (participant !== undefined) hearing.data?.(participant.identity, topic, payload);
  });
}

async function read(track: RemoteTrack, identity: string, hearing: Hearing) {
  const stream = new AudioStream(track, { sampleRate: SAMPLE_RATE, numChannels: 1 });
  for await (const frame of stream) {
    hearing.audio(identity, {
      pcm: new Uint8Array(frame.data.buffer, frame.data.byteOffset, frame.data.byteLength),
      sampleRate: frame.sampleRate,
    });
  }
}
