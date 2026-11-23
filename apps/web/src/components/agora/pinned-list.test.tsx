import type { DirectMessageSummary } from "@agora/contracts";
import { act, fireEvent, render, renderHook, screen, within } from "@testing-library/react";
import { useState } from "react";
import { expect, it, vi } from "vitest";
import { SidebarProvider } from "@/components/ui/sidebar";
import { useDirectMessages } from "@/hooks/use-direct-messages.ts";
import { usePinnedRooms } from "@/hooks/use-pinned-rooms.ts";
import { createApiClient, type ListedRoom } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { fakeRealtime } from "@/testing/fake-event-source.ts";
import { DirectMessageList } from "./direct-message-list.tsx";
import { PinnedList } from "./pinned-list.tsx";
import { RoomList } from "./room-list.tsx";

// #1234: pinning Rooms and direct messages to the top of Work's sidebar, kept in this browser per workspace and person.

const WS_A = "ws_0199e5c2-7f3a-7b4c-8d61-00000000000a";
const WS_B = "ws_0199e5c2-7f3a-7b4c-8d61-00000000000b";
const ANA = "user_0199e5c2-7f3a-7b4c-8d61-000000000001";
const BEA = "user_0199e5c2-7f3a-7b4c-8d61-000000000002";
const LAUNCH = "room_0199e5c2-7f3a-7b4c-8d61-000000000020";
const SYNC = "room_0199e5c2-7f3a-7b4c-8d61-000000000021";
const WITH_BEA = "room_0199e5c2-7f3a-7b4c-8d61-000000000030";

const activeRooms: ListedRoom[] = [
  { id: LAUNCH, name: "Launch plan", mentioned: true, access: "member" },
  { id: SYNC, name: "Weekly sync", mentioned: false, access: "member" },
];
const directMessages: DirectMessageSummary[] = [
  {
    id: WITH_BEA,
    with: { id: BEA, name: "Bea", photoVersion: null },
    lastActivityAt: "2026-11-19T10:00:00.000Z",
    unread: 3,
  },
];

function Sidebar({ workspaceId, rooms }: { workspaceId: string; rooms: ListedRoom[] }) {
  const pinned = usePinnedRooms(workspaceId, ANA);
  const [{ client, realtime }] = useState(() => ({
    client: createApiClient({
      fetch: fakeApiFetch({ "/api/direct-messages": { status: 200, body: { directMessages } } }).fetch,
    }),
    realtime: fakeRealtime().realtime,
  }));
  const list = useDirectMessages({
    client,
    realtime,
    enabled: true,
    onSignedOut: () => undefined,
    failureText: () => "Couldn't load.",
  });
  return (
    <SidebarProvider>
      {pinned && (
        <PinnedList
          ids={pinned.ids}
          pins={pinned.pins}
          rooms={rooms}
          directMessages={list.directMessages}
          selectedId={null}
          onOpen={vi.fn()}
        />
      )}
      <RoomList
        rooms={rooms}
        error={null}
        onRetry={vi.fn(async () => undefined)}
        selectedRoomId={null}
        onOpenRoom={vi.fn()}
        onNewRoom={vi.fn()}
        {...(pinned ? { pins: pinned.pins } : {})}
      />
      <DirectMessageList
        client={client}
        list={list}
        selectedId={null}
        onOpen={vi.fn()}
        {...(pinned ? { pins: pinned.pins } : {})}
      />
    </SidebarProvider>
  );
}

/** The ids the links of a section of the sidebar go to, in order; none when the section is not there. */
const linksOf = (section: string) => {
  const list = screen.queryByRole("list", { name: section });
  return list === null
    ? []
    : within(list)
        .queryAllByRole("link")
        .map((link) => link.getAttribute("href")?.slice(7));
};

/** By the keyboard: Enter on the row's "…", then the item. */
const choose = async (row: string, item: string) => {
  fireEvent.keyDown(await screen.findByRole("button", { name: `Actions for ${row}` }), { key: "Enter" });
  fireEvent.click(within(await screen.findByRole("menu")).getByRole("menuitem", { name: item }));
};

// fails if: pinning does not move the row to "Pinned", the section shows empty, or unpinning does not give it back
it("pinning a Room moves it to Pinned, above the rest, and unpinning returns it to Rooms", async () => {
  render(<Sidebar workspaceId={WS_A} rooms={activeRooms} />);
  expect(screen.queryByRole("list", { name: "Pinned" })).toBeNull();

  await choose("Weekly sync", "Pin to top");

  expect(linksOf("Pinned")).toEqual([SYNC]);
  expect(linksOf("Rooms")).toEqual([LAUNCH]);

  await choose("Weekly sync", "Unpin");

  expect(screen.queryByRole("list", { name: "Pinned" })).toBeNull();
  expect(linksOf("Rooms")).toEqual([LAUNCH, SYNC]);
});

// fails if: a pinned row loses its mention or unread count, or the pinned keep no order of pinning
it("keeps the order of pinning and the mention and unread count on the pinned rows", async () => {
  render(<Sidebar workspaceId={WS_A} rooms={activeRooms} />);

  await choose("Bea", "Pin to top");
  await choose("Launch plan", "Pin to top");

  const pinned = screen.getByRole("list", { name: "Pinned" });
  expect(
    within(pinned)
      .getAllByRole("link")
      .map((link) => link.getAttribute("href")),
  ).toEqual([`/rooms/${WITH_BEA}`, `/rooms/${LAUNCH}`]);
  expect(within(pinned).getByRole("link", { name: "Launch plan Mentioned" })).toBeInTheDocument();
  expect(within(pinned).getByRole("link", { name: /^Bea\s*3\s*waiting$/ })).toBeInTheDocument();
  expect(linksOf("Direct messages")).toEqual([]);
});

// fails if: the pins do not survive a reload, or leak into another workspace
it("survives a reload and stays out of another workspace", async () => {
  const first = render(<Sidebar workspaceId={WS_A} rooms={activeRooms} />);
  await choose("Launch plan", "Pin to top");
  first.unmount();

  const reloaded = render(<Sidebar workspaceId={WS_A} rooms={activeRooms} />);
  expect(linksOf("Pinned")).toEqual([LAUNCH]);
  reloaded.unmount();

  render(<Sidebar workspaceId={WS_B} rooms={activeRooms} />);
  expect(screen.queryByRole("list", { name: "Pinned" })).toBeNull();
  expect(linksOf("Rooms")).toEqual([LAUNCH, SYNC]);
});

// fails if: a pinned Room that was archived or left still shows in Pinned, or breaks the sidebar
it("leaves out of Pinned a Room no longer in the list, as an archived or left one", async () => {
  const before = render(<Sidebar workspaceId={WS_A} rooms={activeRooms} />);
  await choose("Launch plan", "Pin to top");
  before.unmount();

  render(<Sidebar workspaceId={WS_A} rooms={activeRooms.filter((room) => room.id !== LAUNCH)} />);

  expect(screen.queryByRole("list", { name: "Pinned" })).toBeNull();
  expect(linksOf("Rooms")).toEqual([SYNC]);
});

// fails if: a blocked browser store breaks the sidebar, or offers a pin that cannot be kept
it("with the browser store blocked, the sidebar works without Pinned or the pin action", async () => {
  const blocked = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
    throw new DOMException("blocked", "SecurityError");
  });
  try {
    render(<Sidebar workspaceId={WS_A} rooms={activeRooms} />);
    await screen.findByRole("list", { name: "Direct messages" });

    expect(linksOf("Rooms")).toEqual([LAUNCH, SYNC]);
    expect(linksOf("Direct messages")).toEqual([WITH_BEA]);
    expect(screen.queryByRole("list", { name: "Pinned" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Actions for/ })).toBeNull();
  } finally {
    blocked.mockRestore();
  }
});

// fails if: one tab writes the pins it read when it opened over what another tab pinned since
it("two tabs open at once keep each other's pins", () => {
  const first = renderHook(() => usePinnedRooms(WS_A, ANA));
  const second = renderHook(() => usePinnedRooms(WS_A, ANA));

  act(() => first.result.current?.pins.pin(LAUNCH));
  act(() => second.result.current?.pins.pin(SYNC));

  const reloaded = renderHook(() => usePinnedRooms(WS_A, ANA));
  expect(reloaded.result.current?.ids).toEqual([LAUNCH, SYNC]);
});

// fails if: a tab does not follow what another tab of the same person pinned
it("follows a pin made in another tab", () => {
  const tab = renderHook(() => usePinnedRooms(WS_A, ANA));
  localStorage.setItem(`agora:sidebar-pinned:${WS_A}:${ANA}`, JSON.stringify([SYNC]));

  act(() => {
    window.dispatchEvent(new StorageEvent("storage", { key: `agora:sidebar-pinned:${WS_A}:${ANA}` }));
  });

  expect(tab.result.current?.ids).toEqual([SYNC]);
});

// fails if: a pin the store refused to keep shows anyway and vanishes on the next reload
it("a pin the browser store refuses to write does not show", () => {
  const tab = renderHook(() => usePinnedRooms(WS_A, ANA));
  const refused = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new DOMException("full", "QuotaExceededError");
  });
  try {
    act(() => tab.result.current?.pins.pin(LAUNCH));

    expect(tab.result.current?.ids).toEqual([]);
    expect(tab.result.current?.pins.has(LAUNCH)).toBe(false);
  } finally {
    refused.mockRestore();
  }
});
