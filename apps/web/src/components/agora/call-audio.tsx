import { createContext, lazy, Suspense, useEffect, useState } from "react";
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

/**
 * The audio loaded when someone joins. A download that failed is not kept: React keeps what a lazy component resolved
 * with, so the next Join takes a new one and downloads again (an open page whose chunks a deploy replaced, a dropped
 * network).
 */
export function onDemandCallAudio(load: () => Promise<{ default: CallAudio }>): CallAudio {
  const loading = () => {
    const Loaded = lazy(() =>
      load().catch(() => {
        current = loading();
        return { default: Unloaded };
      }),
    );
    return Loaded;
  };
  let current = loading();
  return function OnDemand(props: CallAudioProps) {
    // The same component for the life of each Join: switching would remount the audio and reconnect.
    const [Loaded] = useState(() => current);
    return (
      <Suspense fallback={props.children(CONNECTING)}>
        <Loaded {...props} />
      </Suspense>
    );
  };
}

/** #1215 (ADR-0138): the audio of a Room's call. The app uses LiveKit; a test provides a fake. */
export const CallAudioContext = createContext<CallAudio>(
  // #1215: the LiveKit client weighs more than the rest of the app's first load, so it comes only when someone joins.
  onDemandCallAudio(() => import("./livekit-call-audio.tsx")),
);
