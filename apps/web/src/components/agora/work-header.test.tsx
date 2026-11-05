import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { WorkHeader } from "./work-header.tsx";

const ONLINE = [
  { userId: "user_1", name: "Ana Souza" },
  { userId: "user_2", name: "Bruno Lima" },
  { userId: "user_3", name: "Maya Costa" },
  { userId: "user_4", name: "Dan Reis" },
];

// fails if: Context=Work shows a Room's buttons, or the title is not the page's heading
it("outside a Room the header is the title alone", () => {
  render(<WorkHeader context="Work" title="Work" />);

  expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Work");
  expect(screen.queryAllByRole("button")).toEqual([]);
});

const closedSettings = { settingsOpen: false, toggleSettings: vi.fn() };

// fails if: the header repeats the Room details entry or the name does not expose its open state
it("in a Room, the name is the only Room details entry", () => {
  const toggleSettings = vi.fn();
  render(<WorkHeader context="Room" title="launch-plan" online={[]} settingsOpen toggleSettings={toggleSettings} />);

  expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("launch-plan");
  expect(screen.getByRole("heading", { level: 1, name: "launch-plan" })).toBeVisible();
  expect(
    screen.getAllByRole("button").map((button) => button.textContent || button.getAttribute("aria-label")),
  ).toEqual(["launch-plan"]);
  fireEvent.click(screen.getByRole("button", { name: "launch-plan" }));

  expect(toggleSettings).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("button", { name: "launch-plan" })).toHaveAttribute("aria-expanded", "true");
});

// fails if: Online=Yes does not show three faces and the excess before the buttons, or Online=No shows the list
it("the Room header shows who else is online, three faces and the excess", () => {
  const { rerender } = render(<WorkHeader context="Room" title="launch-plan" online={ONLINE} {...closedSettings} />);

  const online = screen.getByRole("list", { name: "Online" });
  expect([...online.children].map((face) => face.getAttribute("aria-label"))).toEqual([
    "Ana Souza",
    "Bruno Lima",
    "Maya Costa",
    "1 more online",
  ]);

  rerender(<WorkHeader context="Room" title="launch-plan" online={[]} {...closedSettings} />);
  expect(screen.queryByRole("list", { name: "Online" })).toBeNull();
});
