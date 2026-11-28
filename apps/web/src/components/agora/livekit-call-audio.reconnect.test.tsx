import { act, render, screen } from "@testing-library/react";
import { useEffect, useState } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { CallStrip } from "./call-strip.tsx";
import LiveKitCallAudio from "./livekit-call-audio.tsx";

// livekit-client 2.23 and @livekit/components-react 2.9, reduced to the part this bug depends on.
// `useLiveKitRoom` calls `room.connect` again whenever `onError` is a new function. `Room.connect` returns at once
// only while already connected; during a resume it abandons that resume and joins from scratch. Offline, that join
// fails and the room reports the error. Coming back online resumes only a resume that is still running.

type MediaState = "connected" | "reconnecting" | "disconnected";

const net = vi.hoisted(() => {
  let state: MediaState = "connected";
  let connects = 0;
  let coldJoins = 0;
  let onDisconnected: ((reason?: number) => void) | null = null;
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of listeners) listener();
  };
  return {
    state: () => state,
    connects: () => connects,
    coldJoins: () => coldJoins,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    setOnDisconnected: (handler: ((reason?: number) => void) | null) => {
      onDisconnected = handler;
    },
    drop: () => {
      state = "reconnecting";
      notify();
    },
    restore: () => {
      if (state !== "reconnecting") return;
      state = "connected";
      notify();
    },
    serverDisconnect: (reason: number) => {
      state = "disconnected";
      notify();
      onDisconnected?.(reason);
    },
    connect: (): Promise<void> => {
      connects += 1;
      if (state === "connected") return Promise.resolve();
      if (state === "reconnecting") {
        coldJoins += 1;
        state = "disconnected";
        notify();
        onDisconnected?.(0);
        return Promise.reject(new Error("could not establish signal connection"));
      }
      return Promise.reject(new Error("could not establish signal connection"));
    },
    reset: () => {
      state = "connected";
      connects = 0;
      coldJoins = 0;
      onDisconnected = null;
      notify();
    },
  };
});

vi.mock("livekit-client", () => ({
  ConnectionState: {
    Connected: "connected",
    Reconnecting: "reconnecting",
    SignalReconnecting: "signalReconnecting",
    Disconnected: "disconnected",
    Connecting: "connecting",
  },
  DisconnectReason: { UNKNOWN_REASON: 0, CLIENT_INITIATED: 1, DUPLICATE_IDENTITY: 2 },
  MediaDeviceFailure: {
    PermissionDenied: "PermissionDenied",
    getFailure: () => undefined,
  },
}));

vi.mock("@livekit/components-react", async () => {
  const { useEffect, useRef, useSyncExternalStore } = await import("react");
  return {
    RoomAudioRenderer: () => null,
    useConnectionState: () => useSyncExternalStore(net.subscribe, net.state),
    useParticipants: () => [],
    useLocalParticipant: () => ({
      localParticipant: {
        identity: "user_0199e5c2-7f3a-7b4c-8d5e-000000000001",
        setMicrophoneEnabled: () => Promise.resolve(undefined),
      },
      isMicrophoneEnabled: true,
    }),
    useAudioPlayback: () => ({ canPlayAudio: true, startAudio: () => Promise.resolve() }),
    LiveKitRoom: ({
      serverUrl,
      token,
      connect = true,
      onError,
      onDisconnected,
      children,
    }: {
      serverUrl?: string;
      token?: string;
      connect?: boolean;
      onError?: (error: Error) => void;
      onDisconnected?: (reason?: number) => void;
      children?: import("react").ReactNode;
    }) => {
      const gone = useRef(onDisconnected);
      gone.current = onDisconnected;
      useEffect(() => {
        net.setOnDisconnected((reason) => gone.current?.(reason));
        return () => net.setOnDisconnected(null);
      }, []);
      // Same as useLiveKitRoom: the effect has no cleanup, and a rejected connect still reports onError.
      useEffect(() => {
        if (!connect || serverUrl === undefined || token === undefined) return;
        net.connect().catch((error: unknown) => {
          onError?.(error instanceof Error ? error : new Error("could not establish signal connection"));
        });
      }, [connect, serverUrl, token, onError]);
      return children;
    },
  };
});

beforeEach(() => net.reset());

const whoIs = () => ({ kind: "person" as const, name: "Ana", photo: null });

/**
 * The Room around the audio: a render while offline, as the connection banner does, and the audio unmounts once the
 * media server has let the person go.
 */
function Room({ onGone }: { onGone: (reason: "left" | "failed") => void }) {
  const [notice, setNotice] = useState("online");
  const [presence, setPresence] = useState<"in" | "left" | "failed">("in");
  useEffect(() => {
    const offline = () => setNotice("offline");
    const online = () => setNotice("online");
    window.addEventListener("offline", offline);
    window.addEventListener("online", online);
    return () => {
      window.removeEventListener("offline", offline);
      window.removeEventListener("online", online);
    };
  }, []);
  return (
    <>
      <p>network: {notice}</p>
      {presence === "in" ? (
        <LiveKitCallAudio
          url="wss://media.test"
          token="a-token"
          onGone={(reason) => {
            onGone(reason);
            setPresence(reason);
          }}
        >
          {(session) => (
            <CallStrip
              presence={{ kind: "in", session }}
              whoIs={whoIs}
              canEnd={false}
              ending={false}
              endError={null}
              onLeave={() => undefined}
              onEnd={() => undefined}
            />
          )}
        </LiveKitCallAudio>
      ) : (
        <CallStrip
          presence={
            presence === "failed"
              ? { kind: "failed", message: "Couldn't connect to the call. Try again." }
              : { kind: "out" }
          }
          whoIs={whoIs}
          canEnd={false}
          ending={false}
          endError={null}
          onLeave={() => undefined}
          onEnd={() => undefined}
        />
      )}
    </>
  );
}

const band = () => screen.getByRole("region", { name: "Call" });

// fails if: a short network drop is reported as a failed join, so the call stays down after the network returns until
// the person clicks Join
it("after a network drop, the call is back when the network returns, without joining again", async () => {
  const reasons: Array<"left" | "failed"> = [];
  render(<Room onGone={(reason) => reasons.push(reason)} />);
  expect(band()).toHaveTextContent("In the call");
  expect(net.connects()).toBe(1);

  act(() => {
    net.drop();
    window.dispatchEvent(new Event("offline"));
  });
  await act(async () => undefined);

  expect(screen.getByText("network: offline")).toBeVisible();
  expect(reasons).toEqual([]);
  expect(net.coldJoins()).toBe(0);
  expect(band()).toHaveTextContent("In the call");
  expect(screen.queryByRole("alert")).toBeNull();

  act(() => {
    window.dispatchEvent(new Event("online"));
    net.restore();
  });

  expect(screen.getByText("network: online")).toBeVisible();
  expect(reasons).toEqual([]);
  expect(net.connects()).toBe(1);
  expect(net.state()).toBe("connected");
  expect(band()).toHaveTextContent("In the call");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByRole("button", { name: "Join call" })).toBeNull();
});

// fails if: the other tab taking the identity is joined again when the network returns, so the two tabs keep kicking
// each other out
it("a duplicate-identity disconnect stays out when the network returns", () => {
  const reasons: Array<"left" | "failed"> = [];
  render(<Room onGone={(reason) => reasons.push(reason)} />);
  expect(band()).toHaveTextContent("In the call");

  // livekit.DisconnectReason.DUPLICATE_IDENTITY. The client is imported only by livekit-call-audio.tsx (ADR-0138).
  act(() => net.serverDisconnect(2));
  expect(reasons).toEqual(["left"]);
  expect(screen.queryByRole("alert")).toBeNull();
  expect(band()).not.toHaveTextContent("In the call");

  act(() => {
    window.dispatchEvent(new Event("online"));
    net.restore();
  });

  expect(reasons).toEqual(["left"]);
  expect(net.connects()).toBe(1);
  expect(net.state()).toBe("disconnected");
  expect(band()).not.toHaveTextContent("In the call");
  expect(screen.queryByRole("alert")).toBeNull();
});
