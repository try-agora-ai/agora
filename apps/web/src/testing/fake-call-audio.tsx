import { useEffect, useSyncExternalStore } from "react";
import type { CallAudioProps, CallAudioSession } from "@/lib/call-audio.ts";

/**
 * #1215: the audio of a Room's call without a media server. It records each connection the Room opens, and the test
 * moves the session (who is in, who speaks, the microphone) and can make the media server let the person go.
 */
export function fakeCallAudio() {
  const connections: Array<{ url: string; token: string }> = [];
  let open = 0;
  let onGone: CallAudioProps["onGone"] | null = null;
  const listeners = new Set<() => void>();
  let session: CallAudioSession = {
    status: "connected",
    microphone: "on",
    participants: [],
    audioBlocked: false,
    startAudio: () => undefined,
    setMuted: (muted) => update({ microphone: muted ? "muted" : "on" }),
  };
  function update(more: Partial<CallAudioSession>) {
    session = { ...session, ...more };
    for (const listener of listeners) listener();
  }
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };

  function FakeCallAudio({ url, token, onGone: gone, children }: CallAudioProps) {
    onGone = gone;
    useEffect(() => {
      connections.push({ url, token });
      open += 1;
      return () => {
        open -= 1;
      };
    }, [url, token]);
    return children(useSyncExternalStore(subscribe, () => session));
  }

  return {
    CallAudio: FakeCallAudio,
    /** Every connection the Room opened, in order. */
    connections,
    /** How many connections are open now: leaving closes one. */
    open: () => open,
    session: () => session,
    update,
    /** The media server lets the person go, or fails to take them in. */
    gone: (reason: "left" | "failed" | "moved") => onGone?.(reason),
  };
}
