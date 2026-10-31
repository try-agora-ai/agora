import { act, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { HistoryLoader } from "./history-loader.tsx";

afterEach(() => {
  vi.useRealTimers();
});

// fails if: the opening's skeleton does not count its second from the click it is given (#471), or blinks before it
it("the opening's skeleton shows one second after the click it is given, not after it mounts", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  const clicked = Date.now();
  await act(() => vi.advanceTimersByTimeAsync(700));
  render(<HistoryLoader kind="opening" since={clicked} />);

  expect(screen.queryByRole("status", { name: "Loading messages" })).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(300));
  expect(screen.getByRole("status", { name: "Loading messages" })).toBeInTheDocument();
});

// fails if: the line of an older page shows the opening's skeleton instead, as the opening's since (#471) is read
it("an older page says Loading earlier messages…, not the opening's skeleton", () => {
  render(<HistoryLoader kind="earlier" />);

  expect(screen.getByRole("status")).toHaveTextContent("Loading earlier messages…");
  expect(screen.queryByRole("status", { name: "Loading messages" })).toBeNull();
});
