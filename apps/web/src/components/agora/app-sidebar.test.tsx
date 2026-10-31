import { render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { SidebarProvider } from "@/components/ui/sidebar";
import { AppSidebar } from "./app-sidebar.tsx";

const user = { id: "user_01a149ef-6968-776e-8689-a7e5b4999c0d", name: "Ana Lima", email: "ana@acme.test" };
const workspace = {
  id: "workspace_01a149ef-6984-7b5e-a3e4-118754189273",
  name: "Acme",
  slug: "acme",
  role: "owner" as const,
};
const rooms = [
  { id: "room_01a149ef-68cc-745b-8e55-086b22242784", name: "Weekly sync", access: "member" as const },
  { id: "room_01a149ef-6823-7b03-b68c-97fd680ae6d8", name: "Launch plan", access: "member" as const },
].map((room) => ({ ...room, mentioned: false }));

// fails if: Library is drawn as another area or leaks the Work Room list.
it("Area=Library labels every area and hides the Rooms from Work", () => {
  render(
    <SidebarProvider>
      <AppSidebar
        area="library"
        user={user}
        workspace={workspace}
        rooms={rooms}
        roomsError={null}
        onRetryRooms={vi.fn(async () => undefined)}
        selectedRoomId={null}
        onOpenRoom={vi.fn()}
        onNewRoom={vi.fn()}
        onOpenWork={vi.fn()}
        onOpenLibrary={vi.fn()}
        onOpenManage={vi.fn()}
        onSignOut={vi.fn()}
        signingOut={false}
        signOutError={null}
      />
    </SidebarProvider>,
  );

  const sidebar = screen.getByRole("navigation", { name: "Sidebar" });
  const library = within(sidebar).getByRole("button", { name: "Library" });
  expect(library).toHaveAttribute("aria-current", "page");
  expect(library).toHaveTextContent("Library");
  for (const area of ["Work", "Manage"]) {
    const button = within(sidebar).getByRole("button", { name: area });
    expect(button).not.toHaveAttribute("aria-current");
    expect(button).toHaveTextContent(area);
  }
  expect(sidebar.querySelector("[data-slot=sidebar-header]")).toHaveTextContent("AgoraACAcmeWorkLibraryManage");
  expect(within(sidebar).queryByRole("list", { name: "Rooms" })).toBeNull();
  expect(within(sidebar).queryByText("Weekly sync")).toBeNull();
  expect(within(sidebar).queryByText("Launch plan")).toBeNull();
});

// fails if: Manage gains Library/Work content or loses its existing destinations and Room capitalization; #474, or
// draws the Rooms of the shell it shares with Work, or marks or opens another page than the one chosen.
it.each(["people", "all-rooms", "runs"] as const)(
  "Manage on %s keeps People, All Rooms and Runs without Setup or Rooms, and opens each",
  (page) => {
    const opened: string[] = [];
    render(
      <SidebarProvider>
        <AppSidebar
          area="manage"
          manage={{
            page,
            onOpenPeople: () => opened.push("people"),
            onOpenAllRooms: () => opened.push("all-rooms"),
            onOpenRuns: () => opened.push("runs"),
          }}
          user={user}
          workspace={workspace}
          rooms={rooms}
          roomsError={null}
          onRetryRooms={vi.fn(async () => undefined)}
          selectedRoomId={null}
          onOpenRoom={vi.fn()}
          onNewRoom={vi.fn()}
          onOpenWork={vi.fn()}
          onOpenLibrary={vi.fn()}
          onOpenManage={vi.fn()}
          onSignOut={vi.fn()}
          signingOut={false}
          signOutError={null}
        />
      </SidebarProvider>,
    );
    const sidebar = within(screen.getByRole("navigation", { name: "Sidebar" }));
    const links = sidebar.getAllByRole("link");
    expect(links.map((link) => [link.textContent, link.getAttribute("href")])).toEqual([
      ["People", "/manage/people"],
      ["All Rooms", "/manage/rooms"],
      ["Runs", "/manage/runs"],
    ]);
    expect(
      links.filter((link) => link.getAttribute("aria-current") === "page").map((link) => link.textContent),
    ).toEqual([{ people: "People", "all-rooms": "All Rooms", runs: "Runs" }[page]]);
    for (const link of links) link.click();
    expect(opened).toEqual(["people", "all-rooms", "runs"]);
    expect(sidebar.queryByText("Setup")).toBeNull();
    expect(sidebar.queryByRole("list", { name: "Rooms" })).toBeNull();
    expect(sidebar.queryByText("Weekly sync")).toBeNull();
  },
);
