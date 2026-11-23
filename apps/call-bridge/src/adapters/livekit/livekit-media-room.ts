import {
  AudioStream,
  dispose,
  type RemoteParticipant,
  type RemoteTrack,
  type RemoteTrackPublication,
  Room,
  RoomEvent,
  TrackKind,
} from "@livekit/rtc-node";
import type { Hearing, MediaConnection, MediaRoom } from "../../ports/media-room.ts";

/** The rate the tracks are read at: the transcriber's own, so nothing is resampled on our side. */
const SAMPLE_RATE = 24_000;

/**
 * #1216 (ADR-0140): a participant of a call's room on a LiveKit server, through `@livekit/rtc-node` (Apache 2.0). It
 * takes no track by itself: the one that listens subscribes to the audio of whom `hearing.wants`, and reads it as
 * mono PCM at 24 kHz; the others receive nothing.
 */
export function createLiveKitMediaRoom(): MediaRoom {
  return {
    async join({ url, token, hearing }): Promise<MediaConnection> {
      const room = new Room();
      const closed = Promise.withResolvers<void>();
      room.on(RoomEvent.Disconnected, () => closed.resolve());
      if (hearing !== undefined) listen(room, hearing);
      await room.connect(url, token, { autoSubscribe: false, dynacast: false });
      if (hearing !== undefined) {
        // Who was in before this participant: their tracks were published before it could see them.
        for (const participant of room.remoteParticipants.values()) {
          for (const publication of participant.trackPublications.values()) take(hearing, publication, participant);
        }
      }
      return {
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
