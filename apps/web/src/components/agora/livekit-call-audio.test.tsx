import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { CallStrip } from "./call-strip.tsx";
import LiveKitCallAudio from "./livekit-call-audio.tsx";

// #1390: the browser's microphone prompt is still open. LiveKit has put the source in `pendingPublishing` but has not
// started a publication yet (that waits for getUserMedia). A second setMicrophoneEnabled during that wait looks in
// `pendingPublishPromises`, finds nothing, and resolves with no track and no error. The band must not treat that as a
// settled mute.

const mic = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const self = {
    identity: "user_0199e5c2-7f3a-7b4c-8d5e-000000000001",
    name: "Ana",
    isSpeaking: false,
    isMicrophoneEnabled: false,
  };
  let revision = 0;
  let promptOpen = false;
  let promptSettled = false;
  let pending: { resolve: (value: undefined) => void; reject: (error: unknown) => void } | null = null;
  const dropped: Array<(value: undefined) => void> = [];
  const calls: boolean[] = [];

  const emit = () => {
    revision += 1;
    for (const listener of listeners) listener();
  };

  const setMicrophoneEnabled = (on: boolean): Promise<undefined> => {
    calls.push(on);
    // A request is already inside the permission prompt: LiveKit does not start another, and the one it waits for
    // never appears until the prompt answers.
    if (promptOpen) {
      return new Promise((resolve) => {
        dropped.push(resolve);
      });
    }
    if (!promptSettled) {
      promptOpen = true;
      return new Promise((resolve, reject) => {
        pending = { resolve, reject };
      });
    }
    self.isMicrophoneEnabled = on;
    emit();
    return Promise.resolve(undefined);
  };

  return {
    calls,
    localParticipant: { identity: self.identity, setMicrophoneEnabled },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    revision: () => revision,
    enabled: () => self.isMicrophoneEnabled,
    participants: () => [self],
    allow: () => {
      const current = pending;
      pending = null;
      promptOpen = false;
      promptSettled = true;
      self.isMicrophoneEnabled = true;
      emit();
      current?.resolve(undefined);
    },
    deny: (error: unknown) => {
      const current = pending;
      pending = null;
      promptOpen = false;
      promptSettled = true;
      current?.reject(error);
    },
    flushDropped: () => {
      const queued = dropped.splice(0);
      for (const resolve of queued) resolve(undefined);
    },
    reset: () => {
      calls.length = 0;
      dropped.length = 0;
      pending = null;
      promptOpen = false;
      promptSettled = false;
      self.isMicrophoneEnabled = false;
      emit();
    },
  };
});

const room = vi.hoisted(() => {
  let onDisconnected: ((reason?: unknown) => void) | undefined;
  return {
    set: (handler: ((reason?: unknown) => void) | undefined) => {
      onDisconnected = handler;
    },
    disconnect: (reason?: unknown) => onDisconnected?.(reason),
  };
});

vi.mock("livekit-client", () => ({
  ConnectionState: {
    Connected: "connected",
    Reconnecting: "reconnecting",
    SignalReconnecting: "signalReconnecting",
  },
  DisconnectReason: { CLIENT_INITIATED: "CLIENT_INITIATED", DUPLICATE_IDENTITY: "DUPLICATE_IDENTITY" },
  MediaDeviceFailure: {
    PermissionDenied: "PermissionDenied",
    getFailure: (error: unknown) => {
      if (typeof error === "object" && error !== null && "name" in error) {
        if (error.name === "NotAllowedError" || error.name === "PermissionDeniedError") return "PermissionDenied";
        return "Other";
      }
      return undefined;
    },
  },
}));

vi.mock("@livekit/components-react", async () => {
  const { useSyncExternalStore } = await import("react");
  const useRevision = () => useSyncExternalStore(mic.subscribe, mic.revision);
  return {
    LiveKitRoom: ({
      children,
      onDisconnected,
    }: {
      children: import("react").ReactNode;
      onDisconnected?: (reason?: unknown) => void;
    }) => {
      room.set(onDisconnected);
      return children;
    },
    RoomAudioRenderer: () => null,
    useConnectionState: () => "connected",
    useParticipants: () => {
      useRevision();
      return mic.participants();
    },
    useLocalParticipant: () => {
      useRevision();
      return { localParticipant: mic.localParticipant, isMicrophoneEnabled: mic.enabled() };
    },
    useAudioPlayback: () => ({ canPlayAudio: true, startAudio: () => Promise.resolve() }),
  };
});

beforeEach(() => mic.reset());

const blocked = "Your browser blocked the microphone. Allow it in the site settings to talk; you can still listen.";

function band() {
  render(
    <LiveKitCallAudio url="wss://media.test" token="a-token" onGone={() => undefined}>
      {(session) => (
        <CallStrip
          presence={{ kind: "in", session }}
          whoIs={() => ({ kind: "person", name: "Ana", photo: null })}
          canEnd={false}
          ending={false}
          endError={null}
          onLeave={() => undefined}
          onEnd={() => undefined}
        />
      )}
    </LiveKitCallAudio>,
  );
}

const tile = () => {
  const item = screen.getByRole("listitem");
  const read = item.cloneNode(true);
  if (!(read instanceof HTMLElement)) throw new Error("A list item is an element");
  for (const hidden of read.querySelectorAll("[aria-hidden]")) hidden.remove();
  return read.textContent;
};

const asked = () => waitFor(() => expect(mic.calls).toEqual([true]));

// fails if: the open permission prompt is shown as a settled mute, so Unmute stays put and a click adds no feedback
it("while the microphone permission is still pending, the mic reads as on and mute or unmute shows at once", async () => {
  band();
  await asked();
  expect(screen.getByRole("region", { name: "Call" })).toHaveTextContent("In the call");
  expect(screen.getByRole("button", { name: "Mute" })).toHaveAttribute("aria-pressed", "false");
  expect(tile()).toBe("Ana (you)");
  expect(screen.queryByRole("status")).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Mute" }));
  expect(screen.getByRole("button", { name: "Unmute" })).toHaveAttribute("aria-pressed", "true");
  expect(tile()).toBe("Ana (you)Muted");
  expect(mic.calls).toEqual([true]);

  fireEvent.click(screen.getByRole("button", { name: "Unmute" }));
  expect(screen.getByRole("button", { name: "Mute" })).toHaveAttribute("aria-pressed", "false");
  expect(tile()).toBe("Ana (you)");
  expect(mic.calls).toEqual([true]);
  expect(screen.queryByRole("status")).toBeNull();
});

// fails if: allowing the prompt does not leave the person unmuted, or Unmute after a mute chosen during the prompt stays silent
it("once the browser allows the microphone, the person is unmuted, including after choosing mute and then unmute", async () => {
  band();
  await asked();
  fireEvent.click(screen.getByRole("button", { name: "Mute" }));
  fireEvent.click(screen.getByRole("button", { name: "Unmute" }));
  await act(async () => mic.allow());
  await waitFor(() => expect(screen.getByRole("button", { name: "Mute" })).toHaveAttribute("aria-pressed", "false"));
  expect(tile()).toBe("Ana (you)");
  expect(screen.queryByRole("status")).toBeNull();
  expect(mic.calls).toEqual([true]);

  fireEvent.click(screen.getByRole("button", { name: "Mute" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Unmute" })).toHaveAttribute("aria-pressed", "true"));
  expect(tile()).toBe("Ana (you)Muted");
  expect(mic.calls).toEqual([true, false]);

  fireEvent.click(screen.getByRole("button", { name: "Unmute" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Mute" })).toHaveAttribute("aria-pressed", "false"));
  expect(tile()).toBe("Ana (you)");
  expect(mic.calls).toEqual([true, false, true]);
});

// fails if: mute chosen while the prompt is open is forgotten when the browser allows, and the mic turns on
it("mute chosen while the prompt is open stays muted once the browser allows the microphone", async () => {
  band();
  await asked();
  fireEvent.click(screen.getByRole("button", { name: "Mute" }));
  expect(screen.getByRole("button", { name: "Unmute" })).toHaveAttribute("aria-pressed", "true");
  await act(async () => mic.allow());
  await waitFor(() => expect(screen.getByRole("button", { name: "Unmute" })).toHaveAttribute("aria-pressed", "true"));
  expect(tile()).toBe("Ana (you)Muted");
  expect(screen.queryByRole("status")).toBeNull();
  expect(mic.calls).toEqual([true, false]);
});

// fails if: a refusal is wiped when the click's dropped enable resolves, or Unmute stays with no way to allow the mic
it("a refused microphone says how to allow it, and a click during the prompt does not bring Unmute back", async () => {
  band();
  await asked();
  fireEvent.click(screen.getByRole("button", { name: "Mute" }));
  await act(async () => mic.deny(new DOMException("Permission denied", "NotAllowedError")));
  await act(async () => mic.flushDropped());
  expect(screen.getByRole("status")).toHaveTextContent(blocked);
  expect(screen.queryByRole("button", { name: "Unmute" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Mute" })).toBeNull();
  expect(screen.getByRole("button", { name: "Leave" })).toBeEnabled();
});

// fails if: the server dropping this tab because the same person joined elsewhere is an ordinary leave, or that tab
// keeps reporting disconnects (and would reconnect), or a network drop is told as the other tab
it("a duplicate identity tells that the call moved and stops there, and any other disconnect still just leaves", () => {
  const onGone = vi.fn();
  const { unmount } = render(
    <LiveKitCallAudio url="wss://media.test" token="a-token" onGone={onGone}>
      {() => <p>In the call</p>}
    </LiveKitCallAudio>,
  );
  act(() => room.disconnect("DUPLICATE_IDENTITY"));
  expect(onGone).toHaveBeenCalledTimes(1);
  expect(onGone).toHaveBeenCalledWith("moved");
  onGone.mockClear();
  act(() => room.disconnect("UNKNOWN_REASON"));
  expect(onGone).not.toHaveBeenCalled();
  unmount();

  render(
    <LiveKitCallAudio url="wss://media.test" token="a-token" onGone={onGone}>
      {() => <p>In the call</p>}
    </LiveKitCallAudio>,
  );
  act(() => room.disconnect("UNKNOWN_REASON"));
  expect(onGone).toHaveBeenCalledTimes(1);
  expect(onGone).toHaveBeenCalledWith("left");
  onGone.mockClear();
  act(() => room.disconnect("CLIENT_INITIATED"));
  expect(onGone).not.toHaveBeenCalled();
});
