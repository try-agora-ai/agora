import { createContext, lazy, Suspense, useEffect } from "react";
import type { CallAudio, CallAudioProps, CallAudioSession } from "@/lib/call-audio.ts";

/** What the band shows while the media server's code is still on its way: getting in. */
const CONNECTING: CallAudioSession = {
  status: "connecting",
  microphone: "on",
  participants: [],
  audioBlocked: false,
  startAudio: () => undefined,
  setMuted: () => undefined,
};

/** The media server's code could not be loaded: the person is told so, and can join again. */
function Unloaded({ onGone, children }: CallAudioProps) {
  useEffect(() => onGone("failed"), [onGone]);
  return children(CONNECTING);
}

// #1215: the LiveKit client weighs more than the rest of the app's first load, so it comes only when someone joins.
const LiveKitCallAudio = lazy<CallAudio>(() => import("./livekit-call-audio.tsx").catch(() => ({ default: Unloaded })));

function OnDemand(props: CallAudioProps) {
  return (
    <Suspense fallback={props.children(CONNECTING)}>
      <LiveKitCallAudio {...props} />
    </Suspense>
  );
}

/** #1215 (ADR-0138): the audio of a Room's call. The app uses LiveKit; a test provides a fake. */
export const CallAudioContext = createContext<CallAudio>(OnDemand);
