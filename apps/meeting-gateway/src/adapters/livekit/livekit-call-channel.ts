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
import type { Pcm } from "../../ports/audio.ts";
import {
  type CallChannel,
  type ChannelConnection,
  type ChannelListener,
  MEETING_TOPIC,
} from "../../ports/call-channel.ts";

/** The rate the meeting is published at and the agents are read at: the browser's own, so nothing is resampled here. */
const SAMPLE_RATE = 48_000;
/** How much of the meeting is buffered ahead in the track: enough to ride out a slow piece from the browser. */
const QUEUE_MS = 200;

/**
 * #1243 (ADR-0144): the meeting gateway in a call's room on a LiveKit server, through `@livekit/rtc-node` (Apache 2.0).
 * It publishes the meeting as its microphone, takes only the agents' tracks (`agent_…`), never a person's, and sends
 * who speaks in the meeting on the data topic `agora.meeting`, reliably.
 */
export function createLiveKitCallChannel(): CallChannel {
  return {
    async join({ url, token, listener }): Promise<ChannelConnection> {
      const room = new Room();
      const closed = Promise.withResolvers<void>();
      room.on(RoomEvent.Disconnected, () => closed.resolve());
      listen(room, listener);
      await room.connect(url, token, { autoSubscribe: false, dynacast: false });
      const participant = room.localParticipant;
      if (participant === undefined) throw new Error("Not in the room");
      const source = new AudioSource(SAMPLE_RATE, 1, QUEUE_MS);
      try {
        const track = LocalAudioTrack.createAudioTrack("meeting", source);
        await participant.publishTrack(track, new TrackPublishOptions({ source: TrackSource.SOURCE_MICROPHONE }));
      } catch (error) {
        await room.disconnect();
        throw error;
      }
      for (const other of room.remoteParticipants.values()) {
        for (const publication of other.trackPublications.values()) take(publication, other);
      }
      // One piece at a time, in order: the browser hands them at the pace of real time.
      let queue = Promise.resolve();
      const encoder = new TextEncoder();
      return {
        publish(audio) {
          const frame = toFrame(audio);
          queue = queue.then(() => source.captureFrame(frame)).catch(() => undefined);
        },
        async send(message) {
          await participant.publishData(encoder.encode(JSON.stringify(message)), {
            reliable: true,
            topic: MEETING_TOPIC,
          });
        },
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

function toFrame(audio: Pcm): AudioFrame {
  if (audio.sampleRate !== SAMPLE_RATE) throw new Error(`The meeting is ${SAMPLE_RATE} Hz, not ${audio.sampleRate} Hz`);
  return new AudioFrame(audio.samples, SAMPLE_RATE, 1, audio.samples.length);
}

/** Only an agent's voice goes into the meeting: the people of the call are in the meeting themselves. */
function take(publication: RemoteTrackPublication, participant: RemoteParticipant) {
  if (publication.kind === TrackKind.KIND_AUDIO && participant.identity.startsWith("agent_")) {
    publication.setSubscribed(true);
  }
}

function listen(room: Room, listener: ChannelListener) {
  room.on(RoomEvent.TrackPublished, (publication, participant) => take(publication, participant));
  room.on(RoomEvent.TrackSubscribed, (track: RemoteTrack, _publication, participant) => {
    if (track.kind !== TrackKind.KIND_AUDIO) return;
    // A track that breaks while read is as good as gone: the agent is heard again when it publishes again.
    read(track, participant.identity, listener).catch(() => undefined);
  });
}

async function read(track: RemoteTrack, identity: string, listener: ChannelListener) {
  const stream = new AudioStream(track, { sampleRate: SAMPLE_RATE, numChannels: 1 });
  for await (const frame of stream)
    listener.agentAudio(identity, { samples: frame.data, sampleRate: frame.sampleRate });
}
