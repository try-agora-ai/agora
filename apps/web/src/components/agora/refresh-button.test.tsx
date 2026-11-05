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

// fails if: the click does not refresh
it("refreshes on a click when nothing is loading", () => {
  const onRefresh = vi.fn();
  render(<RefreshButton label="Refresh access" pending={false} onRefresh={onRefresh} />);
  fireEvent.click(screen.getByRole("button", { name: "Refresh access" }));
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

// fails if: the icon spins for who asked for less motion (the variant holds only under no-preference), or spins at rest
it("spins only while loading, and only without a request for reduced motion", () => {
  const { rerender } = render(<RefreshButton label="Refresh access" pending={false} onRefresh={() => undefined} />);
  const icon = () => screen.getByRole("button", { name: "Refresh access" }).querySelector("svg");
  expect(icon()).not.toHaveClass("motion-safe:animate-spin");
  rerender(<RefreshButton label="Refresh access" pending onRefresh={() => undefined} />);
  expect(icon()).toHaveClass("motion-safe:animate-spin");
  expect(icon()).not.toHaveClass("animate-spin");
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

// fails if: the touch area falls under 44 px, as the Copy icon of a message has (size-7 is 28 px, -inset-2 adds 8 a side)
it("has the touch area of the other small icon buttons", () => {
  render(<RefreshButton label="Refresh access" pending={false} onRefresh={() => undefined} />);
  const button = screen.getByRole("button", { name: "Refresh access" });
  expect(button).toHaveAttribute("data-size", "icon-sm");
  expect(button).toHaveClass("relative", "after:absolute", "after:-inset-2");
});
