import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { RefreshButton } from "./refresh-button.tsx";

afterEach(() => vi.unstubAllGlobals());

function stubResizeObserver() {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe = () => undefined;
      unobserve = () => undefined;
      disconnect = () => undefined;
    },
  );
}

// fails if: the icon has no name for a screen reader, or a second piece of visible text comes back beside it
it("is an icon named for what it refreshes, with no visible text", () => {
  render(<RefreshButton label="Refresh access" pending={false} onRefresh={() => undefined} />);
  const button = screen.getByRole("button", { name: "Refresh access" });
  expect(button).toHaveTextContent("");
  expect(button.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
});

// fails if: a person who can't read the icon gets no words on hover or keyboard focus
it("says what it refreshes in a tooltip on keyboard focus", async () => {
  stubResizeObserver();
  render(<RefreshButton label="Refresh access" pending={false} onRefresh={() => undefined} />);
  await act(async () => screen.getByRole("button", { name: "Refresh access" }).focus());
  expect(await screen.findByRole("tooltip", { name: "Refresh access" })).toBeVisible();
});

// fails if: the click does not refresh, or the button reads as busy or off when nothing is loading
it("refreshes on a click when nothing is loading", () => {
  const onRefresh = vi.fn();
  render(<RefreshButton label="Refresh access" pending={false} onRefresh={onRefresh} />);
  const button = screen.getByRole("button", { name: "Refresh access" });
  expect(button).not.toHaveAttribute("aria-disabled");
  expect(button).not.toHaveAttribute("aria-busy");
  fireEvent.click(button);
  expect(onRefresh).toHaveBeenCalledTimes(1);
});

// fails if: a click or the keyboard starts a second read while one is under way, or the icon does not show the load
it("while loading it shows the load and does nothing on a click", () => {
  const onRefresh = vi.fn();
  render(<RefreshButton label="Refresh access" pending onRefresh={onRefresh} />);
  const button = screen.getByRole("button", { name: "Refresh access" });
  expect(button).toHaveAttribute("aria-busy", "true");
  expect(button).toHaveAttribute("aria-disabled", "true");
  fireEvent.click(button);
  expect(onRefresh).not.toHaveBeenCalled();
});

// fails if: the load takes the focus away (a disabled button loses it), so the keyboard restarts from the top of the page
it("keeps the focus on the same button through the load", () => {
  stubResizeObserver();
  const { rerender } = render(<RefreshButton label="Refresh access" pending={false} onRefresh={() => undefined} />);
  const button = screen.getByRole("button", { name: "Refresh access" });
  act(() => button.focus());
  rerender(<RefreshButton label="Refresh access" pending onRefresh={() => undefined} />);
  expect(button).not.toBeDisabled();
  expect(button).toHaveFocus();
  rerender(<RefreshButton label="Refresh access" pending={false} onRefresh={() => undefined} />);
  expect(screen.getByRole("button", { name: "Refresh access" })).toBe(button);
  expect(button).toHaveFocus();
});
