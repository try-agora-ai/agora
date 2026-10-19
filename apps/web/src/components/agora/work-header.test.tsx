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

const closedPanels = {
  collectionsOpen: false,
  toggleCollections: vi.fn(),
  membersOpen: false,
  toggleMembers: vi.fn(),
};

// fails if: Rename=Yes does not show the rename, or Collections and Members do not say whether their panel is open
it("an admin's Room header renames and opens Collections and Members", () => {
  const rename = vi.fn();
  const toggleCollections = vi.fn();
  const toggleMembers = vi.fn();
  render(
    <WorkHeader
      context="Room"
      title="launch-plan"
      online={[]}
      rename={rename}
      collectionsOpen={false}
      toggleCollections={toggleCollections}
      membersOpen={false}
      toggleMembers={toggleMembers}
    />,
  );

  expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("launch-plan");
  fireEvent.click(screen.getByRole("button", { name: "Rename Room" }));
  fireEvent.click(screen.getByRole("button", { name: "Collections" }));
  fireEvent.click(screen.getByRole("button", { name: "Members" }));

  expect(rename).toHaveBeenCalledTimes(1);
  expect(toggleCollections).toHaveBeenCalledTimes(1);
  expect(toggleMembers).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("button", { name: "Collections" })).toHaveAttribute("aria-expanded", "false");
  expect(screen.getByRole("button", { name: "Members" })).toHaveAttribute("aria-expanded", "false");
});

// fails if: Rename=No still shows the rename, or Collections is not before Members (design/242-room-collections)
it("a member's Room header has Collections and Members and no rename", () => {
  render(<WorkHeader context="Room" title="launch-plan" online={[]} {...closedPanels} membersOpen />);

  expect(screen.getAllByRole("button").map((button) => button.getAttribute("aria-label"))).toEqual([
    "Collections",
    "Members",
  ]);
  expect(screen.getByRole("button", { name: "Members" })).toHaveAttribute("aria-expanded", "true");
});

// fails if: Online=Yes does not show three faces and the excess before the buttons, or Online=No shows the list
it("the Room header shows who else is online, three faces and the excess", () => {
  const { rerender } = render(<WorkHeader context="Room" title="launch-plan" online={ONLINE} {...closedPanels} />);

  const online = screen.getByRole("list", { name: "Online" });
  expect([...online.children].map((face) => face.getAttribute("aria-label"))).toEqual([
    "Ana Souza",
    "Bruno Lima",
    "Maya Costa",
    "1 more online",
  ]);

  rerender(<WorkHeader context="Room" title="launch-plan" online={[]} {...closedPanels} />);
  expect(screen.queryByRole("list", { name: "Online" })).toBeNull();
});
