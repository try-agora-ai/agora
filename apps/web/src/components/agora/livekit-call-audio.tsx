import {
  LiveKitRoom,
  RoomAudioRenderer,
  useAudioPlayback,
  useConnectionState,
  useLocalParticipant,
  useParticipants,
} from "@livekit/components-react";
import { ConnectionState, DisconnectReason, MediaDeviceFailure, type RoomOptions } from "livekit-client";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { CallAudioProps, CallAudioSession } from "@/lib/call-audio.ts";

type MicrophoneProblem = "blocked" | "unavailable" | null;

// ADR-0138: voice only. The others' audio is always taken whole: there is no video to adapt.
const ROOM_OPTIONS: RoomOptions = {
  adaptiveStream: false,
  dynacast: false,
  audioCaptureDefaults: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
};

const problemOf = (error: unknown): Exclude<MicrophoneProblem, null> =>
  MediaDeviceFailure.getFailure(error) === MediaDeviceFailure.PermissionDenied ? "blocked" : "unavailable";

function Session({
  problem,
  onProblem,
  children,
}: {
  problem: MicrophoneProblem;
  onProblem: (problem: MicrophoneProblem) => void;
  children: (session: CallAudioSession) => ReactNode;
}) {
  const connection = useConnectionState();
  const participants = useParticipants();
  const { localParticipant, isMicrophoneEnabled } = useLocalParticipant();
  const { canPlayAudio, startAudio } = useAudioPlayback();
  // The microphone is turned on here, once connected, and not by LiveKitRoom: there, a refused microphone also reaches
  // onError, which would take the person out of a call they can still listen to.
  const [asked, setAsked] = useState(false);
  const connected = connection === ConnectionState.Connected;
  useEffect(() => {
    if (!connected || asked) return;
    setAsked(true);
    localParticipant.setMicrophoneEnabled(true).then(
      () => onProblem(null),
      (error: unknown) => onProblem(problemOf(error)),
    );
  }, [connected, asked, localParticipant, onProblem]);
  return children({
    // A reconnection keeps the person in the call: LiveKit tries again on its own, and the band stays.
    status:
      connection === ConnectionState.Connected ||
      connection === ConnectionState.Reconnecting ||
      connection === ConnectionState.SignalReconnecting
        ? "connected"
        : "connecting",
    // Until the microphone answers, it reads as on: the person asked to talk, and nothing refused it yet.
    microphone: problem ?? (isMicrophoneEnabled || !asked ? "on" : "muted"),
    participants: participants.map((participant) => ({
      identity: participant.identity,
      name: participant.name ?? "",
      speaking: participant.isSpeaking,
      muted: !participant.isMicrophoneEnabled,
      self: participant.identity === localParticipant.identity,
    })),
    audioBlocked: !canPlayAudio,
    // Refused while the browser still holds the audio: LiveKit keeps it held, and the button stays for another try.
    startAudio: () => void startAudio().catch(() => undefined),
    setMuted: (muted) =>
      void localParticipant.setMicrophoneEnabled(!muted).then(
        () => onProblem(null),
        (error: unknown) => onProblem(problemOf(error)),
      ),
  });
}

/**
 * #1215 (ADR-0138): the call's audio on LiveKit, the only place of the web that imports its SDK. It connects, then turns
 * the microphone on, with no camera; leaving is unmounting it. The others are heard through `RoomAudioRenderer`.
 */
export default function LiveKitCallAudio({ url, token, onGone, children }: CallAudioProps) {
  const [problem, setProblem] = useState<MicrophoneProblem>(null);
  // A failure to connect also disconnects: the person is told it failed, not that the call let them go.
  const failed = useRef(false);
  return (
    <LiveKitRoom
      serverUrl={url}
      token={token}
      connect
      audio={false}
      video={false}
      options={ROOM_OPTIONS}
      className="contents"
      onError={() => {
        if (failed.current) return;
        failed.current = true;
        onGone("failed");
      }}
      onDisconnected={(reason) => {
        // The person's own Leave unmounts this; nothing to tell.
        if (failed.current || reason === DisconnectReason.CLIENT_INITIATED) return;
        onGone("left");
      }}
    >
      <RoomAudioRenderer />
      <Session problem={problem} onProblem={setProblem}>
        {children}
      </Session>
    </LiveKitRoom>
  );
}
