import { render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { CallAudioProps } from "@/lib/call-audio.ts";
import { onDemandCallAudio } from "./call-audio.tsx";

// #1215: the media server's code comes only when someone joins a call; a download that failed is tried again on the next
// Join, not kept as a failure until the page reloads.

function Loaded({ children }: CallAudioProps) {
  return children({
    status: "connected",
    microphone: "on",
    participants: [],
    audioBlocked: false,
    startAudio: () => undefined,
    setMuted: () => undefined,
  });
}

const join = (Audio: ReturnType<typeof onDemandCallAudio>, onGone: CallAudioProps["onGone"]) =>
  render(
    <Audio url="wss://media.test" token="a-token" onGone={onGone}>
      {(session) => <p>{session.status}</p>}
    </Audio>,
  );

// fails if: the person sees nothing while the code downloads, or a failed download is not told as a failure
it("shows the call as connecting while its code downloads, and a failed download as a failure", async () => {
  const load = vi.fn(() => Promise.reject(new Error("chunk gone")));
  const onGone = vi.fn();
  join(onDemandCallAudio(load), onGone);
  expect(screen.getByText("connecting")).toBeVisible();
  await waitFor(() => expect(onGone).toHaveBeenCalledWith("failed"));
});

// fails if: after one failed download, every later Join fails the same way without downloading again
it("downloads the code again on the next Join after a failure", async () => {
  const load = vi
    .fn<() => Promise<{ default: typeof Loaded }>>()
    .mockRejectedValueOnce(new Error("chunk gone"))
    .mockResolvedValueOnce({ default: Loaded });
  const Audio = onDemandCallAudio(load);
  const first = vi.fn();
  const { unmount } = join(Audio, first);
  await waitFor(() => expect(first).toHaveBeenCalledWith("failed"));
  unmount();

  const second = vi.fn();
  join(Audio, second);
  expect(await screen.findByText("connected")).toBeVisible();
  expect(second).not.toHaveBeenCalled();
  expect(load).toHaveBeenCalledTimes(2);
});
