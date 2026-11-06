import { act, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { RunLabel } from "./run-label.tsx";

afterEach(() => vi.useRealTimers());

// fails if: a run that leaves the queue at once shows a line that moves the message and goes away
it("a run says Queued only after a second in the queue", async () => {
  vi.useFakeTimers();
  render(<RunLabel since={Date.now()} />);
  expect(screen.queryByText("Queued")).toBeNull();

  await act(() => vi.advanceTimersByTimeAsync(999));
  expect(screen.queryByText("Queued")).toBeNull();

  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(screen.getByText("Queued")).toBeInTheDocument();
});
