import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { SidebarProvider } from "@/components/ui/sidebar";
import { AppSidebar } from "./app-sidebar.tsx";

const user = {
  id: "user_01a149ef-6968-776e-8689-a7e5b4999c0d",
  name: "Ana Lima",
  email: "ana@acme.test",
  photoVersion: null,
};
const workspace = {
  id: "workspace_01a149ef-6984-7b5e-a3e4-118754189273",
  name: "Acme",
  slug: "acme",
  role: "owner" as const,
  canCreateSkills: true,
};
const rooms = [
  { id: "room_01a149ef-68cc-745b-8e55-086b22242784", name: "Weekly sync", access: "member" as const },
  { id: "room_01a149ef-6823-7b03-b68c-97fd680ae6d8", name: "Launch plan", access: "member" as const },
].map((room) => ({ ...room, mentioned: false }));

// fails if: Library is drawn as another area or leaks the Work Room list.
it("Library shows a single area selector, separate from its workspace and current content", async () => {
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
  expect(library).toHaveAttribute("aria-haspopup", "menu");
  expect(within(sidebar).queryByRole("button", { name: "Work" })).toBeNull();
  expect(within(sidebar).queryByRole("button", { name: "Manage" })).toBeNull();
  fireEvent.keyDown(library, { key: "Enter" });
  const menu = await screen.findByRole("menu", { name: "Workspace areas" });
  expect(
    within(menu)
      .getAllByRole("menuitem")
      .map((item) => item.textContent),
  ).toEqual(["Work", "Library", "ManageOwner"]);
  expect(within(menu).getByRole("menuitem", { name: "Library" })).toHaveAttribute("aria-current", "page");
  expect(within(menu).getByRole("menuitem", { name: "Work" })).not.toHaveAttribute("aria-current");
  fireEvent.keyDown(menu, { key: "Escape" });
  expect(sidebar.querySelector("[data-slot=sidebar-header]")).toHaveTextContent("Agora");
  expect(sidebar).toHaveTextContent("Acme");
  expect(within(sidebar).queryByRole("list", { name: "Rooms" })).toBeNull();
  expect(within(sidebar).queryByText("Weekly sync")).toBeNull();
  expect(within(sidebar).queryByText("Launch plan")).toBeNull();
});

// fails if: Manage gains Library/Work content or loses its existing destinations and Room capitalization; #474, or
// draws the Rooms of the shell it shares with Work, or marks or opens another page than the one chosen.
it.each(["members", "all-rooms", "governance", "runs", "models", "usage", "billing", "security"] as const)(
  "Manage on %s keeps People, All Rooms, Governance, Runs, Models, Usage, Billing and Security without Knowledge or Rooms, and opens each",
  (page) => {
    const opened: string[] = [];
    render(
      <SidebarProvider>
        <AppSidebar
          area="manage"
          page={page}
          onOpenMembers={() => opened.push("members")}
          onOpenAllRooms={() => opened.push("all-rooms")}
          onOpenGovernance={() => opened.push("governance")}
          onOpenSecurity={() => opened.push("security")}
          onOpenRuns={() => opened.push("runs")}
          onOpenModels={() => opened.push("models")}
          onOpenUsage={() => opened.push("usage")}
          onOpenBilling={() => opened.push("billing")}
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
      ["Governance", "/manage/governance"],
      ["Runs", "/manage/runs"],
      ["Models", "/manage/models"],
      ["Usage", "/manage/usage"],
      ["Billing", "/manage/billing"],
      ["Security", "/manage/security"],
    ]);
    expect(
      links.filter((link) => link.getAttribute("aria-current") === "page").map((link) => link.textContent),
    ).toEqual([
      {
        members: "People",
        "all-rooms": "All Rooms",
        governance: "Governance",
        runs: "Runs",
        models: "Models",
        security: "Security",
        usage: "Usage",
        billing: "Billing",
      }[page],
    ]);
    for (const link of links) link.click();
    expect(opened).toEqual(["members", "all-rooms", "governance", "runs", "models", "usage", "billing", "security"]);
    expect(sidebar.queryByText("Knowledge")).toBeNull();
    expect(sidebar.queryByRole("list", { name: "Rooms" })).toBeNull();
    expect(sidebar.queryByText("Weekly sync")).toBeNull();
  },
);

// fails if: collapsing removes the area controls or account, or expanding loses the selected Room.
it("collapsing keeps the named areas and account, then restores the current Room", () => {
  render(
    <SidebarProvider>
      <AppSidebar
        area="work"
        user={user}
        workspace={workspace}
        rooms={rooms}
        roomsError={null}
        onRetryRooms={vi.fn(async () => undefined)}
        selectedRoomId="room_01a149ef-68cc-745b-8e55-086b22242784"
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
  fireEvent.click(screen.getByRole("button", { name: "Collapse sidebar" }));
  expect(screen.queryByRole("list", { name: "Rooms" })).toBeNull();
  for (const name of ["Work", "Ana Lima"]) {
    expect(screen.getByRole("button", { name })).toBeVisible();
  }
  expect(screen.getByRole("button", { name: "Work" })).not.toHaveTextContent("Work");
  expect(screen.getByText("A")).toHaveAccessibleName("Agora");
  fireEvent.click(screen.getByRole("button", { name: "Expand sidebar" }));
  expect(screen.getByRole("link", { name: "Weekly sync" })).toHaveAttribute("aria-current", "page");
});

function librarySidebar(
  page: "agents" | "connections" | "collections" = "agents",
  collections: Array<{ id: string; name: string; audience?: "open" | "restricted" }> = [],
  collectionId: string | null = null,
) {
  return (
    <SidebarProvider>
      <AppSidebar
        area="library"
        path={`/library/${page}`}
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
        library={{
          page,
          onOpenAgents: vi.fn(),
          onOpenConnections: vi.fn(),
          onOpenCollections: vi.fn(),
          onOpenTools: vi.fn(),
          onOpenSkills: vi.fn(),
          collections,
          collectionId,
          onOpenCollection: vi.fn(),
        }}
      />
    </SidebarProvider>
  );
}

// fails if: Knowledge cannot be collapsed, forgets its local preference, or hides the current destination.
it("Knowledge remembers collapsing locally, but opens when one of its destinations becomes current", () => {
  const view = render(librarySidebar());
  const knowledge = screen.getByRole("button", { name: "Knowledge" });
  expect(knowledge).toHaveAttribute("aria-expanded", "true");
  fireEvent.click(knowledge);
  expect(screen.queryByRole("link", { name: "Connections" })).toBeNull();
  expect(screen.queryByRole("link", { name: "Collections" })).toBeNull();
  expect(screen.getByRole("link", { name: "Tools" })).toBeVisible();
  view.unmount();
  const reopened = render(librarySidebar());
  expect(screen.getByRole("button", { name: "Knowledge" })).toHaveAttribute("aria-expanded", "false");
  reopened.rerender(librarySidebar("connections"));
  expect(screen.getByRole("button", { name: "Knowledge" })).toHaveAttribute("aria-expanded", "true");
  expect(screen.getByRole("link", { name: "Connections" })).toHaveAttribute("aria-current", "page");
  fireEvent.click(screen.getByRole("button", { name: "Knowledge" }));
  expect(screen.getByRole("link", { name: "Connections" })).toBeVisible();
});

// fails if: the tree marks another Collection than the open one as current, or leaves the open one unmarked (#944)
it("only the open Collection is current in the tree, in either section", () => {
  const collections = [
    { id: "collection_01a149ef-68cc-745b-8e55-086b22242781", name: "Company", audience: "open" as const },
    { id: "collection_01a149ef-68cc-745b-8e55-086b22242782", name: "Board materials", audience: "restricted" as const },
    { id: "collection_01a149ef-68cc-745b-8e55-086b22242783", name: "Sales playbook", audience: "restricted" as const },
  ];
  render(librarySidebar("collections", collections, "collection_01a149ef-68cc-745b-8e55-086b22242782"));
  const tree = screen.getByRole("list", { name: "Collections" });
  expect(
    within(tree)
      .getAllByRole("link")
      .map((link) => [link.textContent, link.getAttribute("aria-current")]),
  ).toEqual([
    ["Company", null],
    ["Board materials", "true"],
    ["Sales playbook", null],
  ]);
  expect(screen.getByRole("link", { name: "Collections" })).toHaveAttribute("aria-current", "page");
});

// fails if: an empty Collection tree leaves a permanent empty branch in the compact navigation.
it("an empty Collection tree has no expand control or empty branch", () => {
  render(librarySidebar());
  expect(screen.getByRole("link", { name: "Collections" })).toBeVisible();
  expect(screen.queryByRole("button", { name: /Collections/ })).toBeNull();
  expect(screen.queryByText("No Collections yet")).toBeNull();
});

function workSidebarBesidePage() {
  const openLibrary = vi.fn(() => screen.getByRole("heading", { name: "Library" }).focus());
  render(
    <SidebarProvider>
      <AppSidebar
        area="work"
        user={user}
        workspace={workspace}
        rooms={rooms}
        roomsError={null}
        onRetryRooms={vi.fn(async () => undefined)}
        selectedRoomId={null}
        onOpenRoom={vi.fn()}
        onNewRoom={vi.fn()}
        onOpenWork={vi.fn()}
        onOpenLibrary={openLibrary}
        onOpenManage={vi.fn()}
        onSignOut={vi.fn()}
        signingOut={false}
        signOutError={null}
      />
      <main>
        <h1 tabIndex={-1}>Library</h1>
      </main>
    </SidebarProvider>,
  );
  return { selector: screen.getByRole("button", { name: "Work" }), openLibrary };
}

/** Radix restores focus in a task queued when the menu leaves; wait for that task, not just for the menu. */
async function menuClosed() {
  await waitFor(() => expect(screen.queryByRole("menu", { name: "Workspace areas" })).toBeNull());
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
}

// fails if: the selector takes focus from the page that an area choice focused, before or after an Escape.
it("choosing an area leaves focus on its page, while Escape returns focus to the selector", async () => {
  const { selector, openLibrary } = workSidebarBesidePage();
  const page = screen.getByRole("heading", { name: "Library" });
  for (const close of ["choose", "Escape", "choose"] as const) {
    fireEvent.keyDown(selector, { key: "Enter" });
    const menu = await screen.findByRole("menu", { name: "Workspace areas" });
    if (close === "Escape") fireEvent.keyDown(menu, { key: "Escape" });
    else fireEvent.click(within(menu).getByRole("menuitem", { name: "Library" }));
    await menuClosed();
    expect(close === "Escape" ? selector : page).toHaveFocus();
  }
  expect(openLibrary).toHaveBeenCalledTimes(2);
});

// fails if: the selector's own exception for a pointer click also keeps its menu open when focus moves to it.
it("focus moving from the open area menu to its selector closes the menu", async () => {
  const { selector } = workSidebarBesidePage();
  fireEvent.keyDown(selector, { key: "Enter" });
  await screen.findByRole("menu", { name: "Workspace areas" });
  act(() => selector.focus());
  await menuClosed();
  expect(selector).toHaveAttribute("aria-expanded", "false");
  expect(selector).toHaveFocus();
});
