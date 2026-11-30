import {
  LiveKitRoom,
  RoomAudioRenderer,
  useAudioPlayback,
  useConnectionState,
  useLocalParticipant,
  useParticipants,
} from "@livekit/components-react";
import { ConnectionState, DisconnectReason, MediaDeviceFailure, type RoomOptions } from "livekit-client";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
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
  // `asked` only stops this effect from starting twice. It flips when the request starts, before the browser has
  // answered. Until then LiveKit has no publication, and another setMicrophoneEnabled resolves with no track and no
  // error (LocalParticipant.setTrackEnabled). The click is kept in `chosen` and applied when the prompt answers.
  const [asked, setAsked] = useState(false);
  const [settled, setSettled] = useState(false);
  const [choice, setChoice] = useState<"on" | "muted">("on");
  const chosen = useRef<"on" | "muted">("on");
  const connected = connection === ConnectionState.Connected;
  useEffect(() => {
    if (!connected || asked) return;
    setAsked(true);
    localParticipant.setMicrophoneEnabled(true).then(
      () => {
        if (chosen.current === "on") {
          setSettled(true);
          onProblem(null);
          return;
        }
        void localParticipant.setMicrophoneEnabled(false).then(
          () => {
            setSettled(true);
            onProblem(null);
          },
          (error: unknown) => {
            setSettled(true);
            onProblem(problemOf(error));
          },
        );
      },
      (error: unknown) => {
        setSettled(true);
        onProblem(problemOf(error));
      },
    );
  }, [connected, asked, localParticipant, onProblem]);
  // Until the browser answers, it reads as what the person chose. Nothing has refused the microphone yet.
  const microphone = problem ?? (!settled ? choice : isMicrophoneEnabled ? "on" : "muted");
  return children({
    // A reconnection keeps the person in the call: LiveKit tries again on its own, and the band stays.
    status:
      connection === ConnectionState.Connected ||
      connection === ConnectionState.Reconnecting ||
      connection === ConnectionState.SignalReconnecting
        ? "connected"
        : "connecting",
    microphone,
    participants: participants.map((participant) => ({
      identity: participant.identity,
      name: participant.name ?? "",
      speaking: participant.isSpeaking,
      // The track is not published while the prompt is open, so LiveKit's flag would say muted before anyone refused.
      muted:
        participant.identity === localParticipant.identity && !settled
          ? microphone === "muted"
          : !participant.isMicrophoneEnabled,
      self: participant.identity === localParticipant.identity,
    })),
    audioBlocked: !canPlayAudio,
    // Refused while the browser still holds the audio: LiveKit keeps it held, and the button stays for another try.
    startAudio: () => void startAudio().catch(() => undefined),
    setMuted: (muted) => {
      if (!settled) {
        const next = muted ? "muted" : "on";
        chosen.current = next;
        setChoice(next);
        return;
      }
      void localParticipant.setMicrophoneEnabled(!muted).then(
        () => onProblem(null),
        (error: unknown) => onProblem(problemOf(error)),
      );
    },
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
  // LiveKit connects again whenever `onError` is a new function. While it is resuming, that second connect abandons
  // the resume and joins from scratch (livekit-client 2.23); offline, the join fails and the person is told the call
  // is gone. The resume, including the one LiveKit finishes when the browser is back online, only completes if this
  // stays mounted, so the callbacks keep one identity and read the latest `onGone` through a ref.
  const onGoneRef = useRef(onGone);
  onGoneRef.current = onGone;
  const handleError = useCallback(() => {
    if (failed.current) return;
    failed.current = true;
    onGoneRef.current("failed");
  }, []);
  const handleDisconnected = useCallback((reason?: DisconnectReason) => {
    // The person's own Leave unmounts this; nothing to tell. A duplicate identity is the other tab, and is not joined
    // again: joining would put the two tabs back to kicking each other out.
    if (failed.current || reason === DisconnectReason.CLIENT_INITIATED) return;
    onGoneRef.current("left");
  }, []);
  return (
    <LiveKitRoom
      serverUrl={url}
      token={token}
      connect
      audio={false}
      video={false}
      options={ROOM_OPTIONS}
      className="contents"
      onError={handleError}
      onDisconnected={handleDisconnected}
    >
      <RoomAudioRenderer />
      <Session problem={problem} onProblem={setProblem}>
        {children}
      </Session>
    </LiveKitRoom>
  );
}
