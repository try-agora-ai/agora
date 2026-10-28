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

// fails if: Manage gains Library/Work content or loses its existing destinations and Room capitalization.
it("Manage keeps Members, All Rooms and Runs without Setup or Rooms", () => {
  render(
    <SidebarProvider>
      <AppSidebar
        area="manage"
        page="members"
        user={user}
        workspace={workspace}
        onOpenMembers={vi.fn()}
        onOpenAllRooms={vi.fn()}
        onOpenRuns={vi.fn()}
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
  expect(sidebar.getAllByRole("link").map((link) => [link.textContent, link.getAttribute("href")])).toEqual([
    ["Members", "/manage/members"],
    ["All Rooms", "/manage/rooms"],
    ["Runs", "/manage/runs"],
  ]);
  expect(sidebar.queryByText("Setup")).toBeNull();
  expect(sidebar.queryByRole("list", { name: "Rooms" })).toBeNull();
});
