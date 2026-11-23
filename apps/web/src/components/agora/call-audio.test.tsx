import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { CallAudioProps } from "@/lib/call-audio.ts";
import { onDemandCallAudio } from "./call-audio.tsx";

// #1215: the media server's code comes only when someone joins a call. A download that fails reloads the page once, as
// every area of the app does (lazyArea): a deploy replaced the chunks the open page knows. Failing again after that, the
// person is told so, and the next Join downloads again.

const RELOADED = "agora.reloaded-for-chunk.call-audio";

// The page's sessionStorage outlives this file's tests in the worker (#819).
afterEach(() => window.sessionStorage.removeItem(RELOADED));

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

// fails if: a page whose chunks a deploy replaced keeps asking for the old one instead of reloading once
it("reloads the page once when the code cannot be downloaded", async () => {
  const reload = vi.fn();
  const onGone = vi.fn();
  join(
    onDemandCallAudio(() => Promise.reject(new Error("chunk gone")), reload),
    onGone,
  );
  await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
  expect(window.sessionStorage.getItem(RELOADED)).toBe("1");
  expect(onGone).not.toHaveBeenCalled();
  expect(screen.getByText("connecting")).toBeVisible();
});

const join = (Audio: ReturnType<typeof onDemandCallAudio>, onGone: CallAudioProps["onGone"]) =>
  render(
    <Audio url="wss://media.test" token="a-token" onGone={onGone}>
      {(session) => <p>{session.status}</p>}
    </Audio>,
  );

// fails if: the person sees nothing while the code downloads, or a download failing again after the reload is not told
// as a failure, or reloads again in a loop
it("shows the call as connecting while its code downloads, and a failure after the reload as a failure", async () => {
  window.sessionStorage.setItem(RELOADED, "1");
  const load = vi.fn(() => Promise.reject(new Error("chunk gone")));
  const reload = vi.fn();
  const onGone = vi.fn();
  join(onDemandCallAudio(load, reload), onGone);
  expect(screen.getByText("connecting")).toBeVisible();
  await waitFor(() => expect(onGone).toHaveBeenCalledWith("failed"));
  expect(reload).not.toHaveBeenCalled();
});

// fails if: after one failed download, every later Join fails the same way without downloading again; or a download
// that worked keeps the mark, so the next deploy does not reload
it("downloads the code again on the next Join after a failure, and forgets the reload once it loads", async () => {
  window.sessionStorage.setItem(RELOADED, "1");
  const load = vi
    .fn<() => Promise<{ default: typeof Loaded }>>()
    .mockRejectedValueOnce(new Error("chunk gone"))
    .mockResolvedValueOnce({ default: Loaded });
  const Audio = onDemandCallAudio(load, () => undefined);
  const first = vi.fn();
  const { unmount } = join(Audio, first);
  await waitFor(() => expect(first).toHaveBeenCalledWith("failed"));
  unmount();

  const second = vi.fn();
  join(Audio, second);
  expect(await screen.findByText("connected")).toBeVisible();
  expect(second).not.toHaveBeenCalled();
  expect(load).toHaveBeenCalledTimes(2);
  expect(window.sessionStorage.getItem(RELOADED)).toBeNull();
});
