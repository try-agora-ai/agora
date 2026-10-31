import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { SidebarProvider } from "@/components/ui/sidebar";
import { RoomList } from "./room-list.tsx";

// #441: the filter "Archived" of the sidebar's Rooms.

const ROOM = {
  id: "room_01a149ef-68cc-745b-8e55-086b22242784",
  name: "Launch",
  mentioned: false,
  access: "member" as const,
};

function renderList(rooms: Array<typeof ROOM> | null, archived?: { shown: boolean; onToggle: () => void }) {
  render(
    <SidebarProvider>
      <RoomList
        rooms={rooms}
        error={null}
        onRetry={vi.fn(async () => undefined)}
        selectedRoomId={null}
        onOpenRoom={() => undefined}
        onNewRoom={() => undefined}
        archived={archived}
      />
    </SidebarProvider>,
  );
}

// fails if: a list without the filter offers it, or is not named Rooms
it("a list without the filter is named Rooms and offers no Archived Rooms", () => {
  renderList([]);

  expect(screen.getByText("No Rooms yet")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Archived Rooms" })).toBeNull();
});

// fails if: the filter off reads as on, or its switch does not reach the screen
it("with the filter off the list is Rooms and the switch is not pressed", () => {
  const onToggle = vi.fn();
  renderList([ROOM], { shown: false, onToggle });

  expect(screen.getByRole("list", { name: "Rooms" })).toBeVisible();
  expect(screen.queryByText("No Rooms yet")).toBeNull();
  const toggle = screen.getByRole("button", { name: "Archived Rooms" });
  expect(toggle).toHaveAttribute("aria-pressed", "false");
  fireEvent.click(toggle);
  expect(onToggle).toHaveBeenCalledTimes(1);
});

// fails if: the filter on keeps the name Rooms, or its empty list hints at the person's other Rooms
it('with the filter on the list is "Archived", pressed, and an empty one says "No archived Rooms"', () => {
  renderList([], { shown: true, onToggle: () => undefined });

  expect(screen.getByText("Archived")).toBeVisible();
  expect(screen.getByText("No archived Rooms")).toBeVisible();
  expect(screen.queryByText("No Rooms yet")).toBeNull();
  expect(screen.getByRole("button", { name: "Archived Rooms" })).toHaveAttribute("aria-pressed", "true");
});

// fails if: the archived Rooms still loading read as none
it("while the archived Rooms load, the list says nothing yet", () => {
  renderList(null, { shown: true, onToggle: () => undefined });

  expect(screen.queryByText("No archived Rooms")).toBeNull();
  expect(screen.queryByRole("list")).toBeNull();
});
