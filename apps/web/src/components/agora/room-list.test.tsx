import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { SidebarProvider } from "@/components/ui/sidebar";
import { RoomList } from "./room-list.tsx";

const rooms = [
  { id: "room_01a149ef-68cc-745b-8e55-086b22242784", name: "Weekly sync", mentioned: true },
  { id: "room_01a149ef-6823-7b03-b68c-97fd680ae6d8", name: "Launch plan", mentioned: false },
  { id: "room_01a149ef-6833-7b03-b68c-97fd680ae6d9", name: "General", mentioned: false },
].map((room) => ({ ...room, access: "member" as const }));

const renderList = (props: Partial<Parameters<typeof RoomList>[0]> = {}) => {
  const onOpenRoom = vi.fn();
  const onNewRoom = vi.fn();
  const view = render(
    <SidebarProvider>
      <RoomList
        rooms={rooms}
        error={null}
        onRetry={vi.fn(async () => undefined)}
        selectedRoomId={rooms[1]?.id ?? null}
        onOpenRoom={onOpenRoom}
        onNewRoom={onNewRoom}
        {...props}
      />
    </SidebarProvider>,
  );
  return { ...view, onOpenRoom, onNewRoom };
};

// fails if: State=Some loses the list's name, its order, or the Room open stops being announced as the current page
it("State=Some lists the Rooms under the name Rooms, with the Room open as the current page", () => {
  renderList();

  const list = screen.getByRole("list", { name: "Rooms" });
  expect(
    within(list)
      .getAllByRole("link")
      .map((link) => link.getAttribute("href")),
  ).toEqual([
    "/rooms/room_01a149ef-68cc-745b-8e55-086b22242784",
    "/rooms/room_01a149ef-6823-7b03-b68c-97fd680ae6d8",
    "/rooms/room_01a149ef-6833-7b03-b68c-97fd680ae6d9",
  ]);
  expect(within(list).getByRole("link", { current: "page" })).toHaveAccessibleName("Launch plan");
  expect(screen.queryByRole("alert")).toBeNull();
});

// fails if: the "@" of a mention is only a symbol, with nothing for a screen reader
it('a mentioned Room is read as "mentioned", and the "@" itself is hidden from screen readers', () => {
  renderList();

  const link = screen.getByRole("link", { name: "Weekly sync Mentioned" });
  expect(within(link).getByRole("img", { name: "Mentioned" }).querySelector("svg")).toHaveAttribute("aria-hidden");
  expect(screen.getByRole("link", { name: "General" })).not.toHaveTextContent("@");
});

// fails if: the "+" has no name, or a click on it or on a Room does not reach the screen
it('the "+" is named New Room and opens it; a Room opens in the page', () => {
  const { onOpenRoom, onNewRoom } = renderList();

  expect(screen.queryByRole("button", { name: "New Room" })).not.toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "New Room" }));
  expect(onNewRoom).toHaveBeenCalledTimes(1);

  fireEvent.click(screen.getByRole("link", { name: "General" }));
  expect(onOpenRoom).toHaveBeenCalledWith("room_01a149ef-6833-7b03-b68c-97fd680ae6d9");
});

// fails if: the "+" or a Room leaves the keyboard's reach, or the order of Tab stops following the list
it('the keyboard reaches the "+" and then each Room, in the order of the list', () => {
  const { container } = renderList();

  const stops = [...container.querySelectorAll<HTMLElement>("a[href], button")].filter(
    (element) => element.tabIndex >= 0,
  );
  expect(stops.map((element) => element.textContent || element.getAttribute("aria-label"))).toEqual([
    "New Room",
    "Weekly sync ",
    "Launch plan",
    "General",
  ]);
});

// fails if: Rooms=Empty hints at Rooms the person cannot see, or shows the error or the skeleton
it('State=Empty says only "No Rooms yet"', () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  const { container } = renderList({ rooms: [] });

  expect(screen.getByText("No Rooms yet")).toBeVisible();
  expect(screen.queryAllByRole("link")).toEqual([]);
  expect(screen.queryByRole("alert")).toBeNull();
  // #476: not even once the second of the loading passed.
  act(() => vi.advanceTimersByTime(1_000));
  vi.useRealTimers();
  expect(container.querySelector('[data-slot="skeleton"]')).toBeNull();
});

// fails if: State=Loading shows no placeholder once a second passed, one before it (#476, the founder's rule of #111),
// or says the list is empty before it arrives
it("State=Loading shows nothing for a second, then the skeleton of a row, and no list yet", () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  const { container } = renderList({ rooms: null });

  expect(container.querySelector('[data-slot="skeleton"]')).toBeNull();
  act(() => vi.advanceTimersByTime(1_000));
  vi.useRealTimers();
  // #706: a shape that says nothing, hidden from assistive technology.
  expect(container.querySelector('[data-slot="skeleton"]')).toHaveAttribute("aria-hidden", "true");
  expect(screen.queryByRole("list", { name: "Rooms" })).toBeNull();
  expect(screen.queryByText("No Rooms yet")).toBeNull();
});

// fails if: State=Error is silent, or still shows the skeleton beside the message
it("State=Error announces why the list could not load, without the skeleton", () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  const { container } = renderList({
    rooms: null,
    error: "Agora couldn't connect. Check your connection and try again.",
  });
  // #476: not even once the second of the loading passed.
  act(() => vi.advanceTimersByTime(1_000));
  vi.useRealTimers();

  expect(screen.getByRole("alert")).toHaveTextContent("Agora couldn't connect. Check your connection and try again.");
  expect(container.querySelector('[data-slot="skeleton"]')).toBeNull();
  expect(screen.getByRole("button", { name: "New Room" })).toBeVisible();
});
