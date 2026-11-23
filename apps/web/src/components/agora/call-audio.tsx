import { createContext, lazy, Suspense, useEffect, useState } from "react";
import type { CallAudio, CallAudioProps, CallAudioSession } from "@/lib/call-audio.ts";
import { reloadedFor } from "@/lib/lazy-area.tsx";

const CHUNK = "call-audio";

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
 * The audio loaded when someone joins. A download that fails reloads the page once, as every area does (`lazyArea`): a
 * deploy replaced the chunks the open page knows. Failing again after that, the person is told so; and since React keeps
 * what a lazy component resolved with, the next Join takes a new one and downloads again.
 */
export function onDemandCallAudio(
  load: () => Promise<{ default: CallAudio }>,
  /** Loads the page again; only tests pass it. */
  reload = () => window.location.reload(),
): CallAudio {
  const loading = () =>
    lazy(() =>
      load().then(
        (loaded) => {
          window.sessionStorage.removeItem(reloadedFor(CHUNK));
          return loaded;
        },
        () => {
          if (window.sessionStorage.getItem(reloadedFor(CHUNK)) === null) {
            window.sessionStorage.setItem(reloadedFor(CHUNK), "1");
            reload();
            return new Promise<never>(() => undefined);
          }
          current = loading();
          return { default: Unloaded };
        },
      ),
    );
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
